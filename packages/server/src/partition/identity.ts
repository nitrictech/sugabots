import type { SqlStorage } from "@cloudflare/workers-types";
import {
	type CurrentUser,
	type EventStream,
	streamEvent,
	workspaceStream,
} from "@sugabots/contracts";
import { Audience } from "@sugabots/core/database/events/audience";
import type { EventOutbox } from "@sugabots/core/database/events/outbox";
import { processLayer } from "@sugabots/core/tiers";
import { Clock, Effect, Layer } from "effect";
import { Cookies } from "effect/http";
import { Authentication } from "../auth/authentication.ts";
import { admissionHeader } from "./protocol.ts";

type Preferences = {
	level: string;
	paused_until: number | null;
	quiet_hours: string | null;
	turn_failures: number;
	automation_runs: string;
	updated_at: number;
};

export interface Profile {
	user: CurrentUser;
	verified: number;
	revision: number;
	preferences?: Preferences;
}

export interface Admission {
	session: string;
	profile: Profile;
}

/** Set only by the trusted gateway on the private workspace binding.
 * The gateway deletes every inbound copy, including for anonymous routes.
 */
export function admissionOf(headers: Headers): Admission | undefined {
	const admission = headers.get(admissionHeader);
	return admission ? JSON.parse(decodeURIComponent(admission)) : undefined;
}

/** A workspace has no account credentials or session tokens. The directory
 * verified the user before the gateway invoked this private object.
 */
export const workspaceAuthentication = Layer.succeed(
	Authentication.Service,
	Authentication.Service.of({
		handler: () => Effect.succeed(new Response(null, { status: 404 })),
		identify: (headers) =>
			Effect.sync(() => {
				const identity = admissionOf(headers);
				if (!identity) return undefined;
				const { id, name, email, image } = identity.profile.user;
				return {
					user: { id, name, email, image },
					session: identity.session,
					refreshedCookies: Cookies.empty,
				};
			}),
		refreshedCookies: () => Effect.succeed(Cookies.empty),
		user: () => Effect.succeed(undefined),
	}),
).pipe(processLayer);

/** The version covers both profile fields and notification preferences.
 * It is independent of the wall clock and advances inside the source write.
 */
export function profileOf(
	sql: SqlStorage,
	userId: string,
	profileTable: "directory_profile" | "local_profile" = "directory_profile",
): Profile {
	const { id, name, email, image, verified, revision, level, ...preferences } = sql
		.exec<
			{
				id: string;
				name: string;
				email: string;
				image: string | null;
				verified: number;
				revision: number;
				level: string | null;
			} & Omit<Preferences, "level">
		>(
			`select m.id,m.name,m.email,m.image,m.email_verified as verified,coalesce(p.revision,0) as revision,
			s.level,s.paused_until,s.quiet_hours,s.turn_failures,s.automation_runs,s.updated_at
		from user m left join ${profileTable} p on p.user_id=m.id
		left join notification_settings s on s.member_id=m.id where m.id=?`,
			userId,
		)
		.one();
	return {
		user: { id, name, email, image },
		verified,
		revision,
		...(level === null ? {} : { preferences: { level, ...preferences } }),
	};
}

/** Keep only the fields needed for authorship, invitation acceptance and
 * local permission checks. Later deliveries of older requests cannot undo
 * a rename or preference change. Must run in the receiving transaction.
 */
export function applyProfile(
	sql: SqlStorage,
	workspaceId: string,
	profile: Profile,
): EventOutbox.CommittedEvent[] {
	const { user, revision, verified, preferences } = profile;
	const [current] = sql
		.exec<{ name: string; revision: number }>(
			`select m.name,coalesce(p.revision,-1) as revision
		from user m left join local_profile p on p.user_id=m.id where m.id=?`,
			user.id,
		)
		.toArray();
	if (current && current.revision >= revision) return [];
	sql.exec(
		`insert into user(id,name,email,image,email_verified) values(?,?,?,?,?)
		on conflict(id) do update set name=excluded.name,email=excluded.email,image=excluded.image,email_verified=excluded.email_verified`,
		user.id,
		user.name,
		user.email,
		user.image,
		verified,
	);
	sql.exec(
		`insert into local_profile(user_id,revision) values(?,?)
		on conflict(user_id) do update set revision=excluded.revision`,
		user.id,
		revision,
	);
	if (preferences) {
		sql.exec(
			`insert into notification_settings(member_id,level,paused_until,quiet_hours,turn_failures,automation_runs,updated_at)
			values(?,?,?,?,?,?,?) on conflict(member_id) do update set
			level=excluded.level,paused_until=excluded.paused_until,quiet_hours=excluded.quiet_hours,
			turn_failures=excluded.turn_failures,automation_runs=excluded.automation_runs,updated_at=excluded.updated_at`,
			user.id,
			preferences.level,
			preferences.paused_until,
			preferences.quiet_hours,
			preferences.turn_failures,
			preferences.automation_runs,
			preferences.updated_at,
		);
	} else if (current) sql.exec("delete from notification_settings where member_id=?", user.id);
	if (!current || current.name === user.name) return [];
	const event = Audience.forWorkspace(streamEvent("member.changed", { memberId: user.id }));
	return [appendEvent(sql, workspaceStream(workspaceId), event)];
}

/** Use the receiving log's sequence. Publish only after the transaction commits. */
export function appendEvent(
	sql: SqlStorage,
	stream: EventStream,
	event: EventOutbox.PendingEvent["event"],
	createdAt = Effect.runSync(Clock.currentTimeMillis),
): EventOutbox.CommittedEvent {
	const { seq } = sql
		.exec<{ seq: number }>(
			"insert into event(stream,type,payload,created_at) values(?,?,?,?) returning seq",
			stream,
			event.type,
			JSON.stringify(event),
			createdAt,
		)
		.one();
	return { seq, stream, event };
}
