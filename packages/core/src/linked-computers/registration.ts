import { randomBytes } from "node:crypto";
import { ResourceHidden } from "@sugabots/contracts/errors/proofs";
import type {
	LinkedComputer,
	LinkedComputerRegistration,
} from "@sugabots/contracts/linked-computers";
import { and, eq, sql } from "drizzle-orm";
import { Effect } from "effect";
import { query, transaction, writtenRow } from "../database/database.ts";
import type { IsMember } from "../proofs/is-member.ts";
import { isOnline, notify, tokenDigest } from "./link-store.ts";
import { linkedComputer } from "./sql.ts";

const TOKEN_BYTES = 32;
const TOKEN_LIFETIME_SECONDS = 120;

const linkedComputerView = {
	id: linkedComputer.id,
	name: linkedComputer.name,
	platform: linkedComputer.platform,
	createdAt: linkedComputer.createdAt,
	lastSeenAt: linkedComputer.lastSeenAt,
	online: isOnline,
};

function viewOf(
	row: Pick<
		typeof linkedComputer.$inferSelect,
		"id" | "name" | "platform" | "createdAt" | "lastSeenAt"
	> & { online: boolean },
): LinkedComputer {
	return {
		...row,
		createdAt: row.createdAt.toISOString(),
		lastSeenAt: row.lastSeenAt?.toISOString() ?? null,
	};
}

export const register = <P>(member: IsMember<P>, input: LinkedComputerRegistration) =>
	transaction(
		Effect.gen(function* () {
			const token = randomBytes(TOKEN_BYTES).toString("base64url");
			const fields = {
				name: input.name,
				platform: input.platform,
				tokenDigest: tokenDigest(token),
				tokenExpiresAt: sql`clock_timestamp() + ${TOKEN_LIFETIME_SECONDS} * interval '1 second'`,
				tokenSessionId: member.session,
			};
			const row = yield* query((db) =>
				db
					.insert(linkedComputer)
					.values({ memberId: member.member, machineKey: input.machineKey, ...fields })
					.onConflictDoUpdate({
						target: [linkedComputer.memberId, linkedComputer.machineKey],
						set: fields,
					})
					.returning({ id: linkedComputer.id, tokenExpiresAt: linkedComputer.tokenExpiresAt }),
			).pipe(Effect.flatMap(writtenRow("linked_computer")));
			if (!row.tokenExpiresAt) return yield* Effect.die(new Error("The link token has no expiry"));
			const registered = yield* query((db) =>
				db.select(linkedComputerView).from(linkedComputer).where(eq(linkedComputer.id, row.id)),
			).pipe(Effect.flatMap(writtenRow("linked_computer")));
			return {
				linkedComputer: viewOf(registered),
				link: { token, expiresAt: row.tokenExpiresAt.toISOString() },
			};
		}),
	);

export const list = <P>(member: IsMember<P>) =>
	query((db) =>
		db
			.select(linkedComputerView)
			.from(linkedComputer)
			.where(eq(linkedComputer.memberId, member.member))
			.orderBy(linkedComputer.createdAt, linkedComputer.id),
	).pipe(Effect.map((rows) => rows.map(viewOf)));

export const forget = <P>(member: IsMember<P>, linkedComputerId: string) =>
	transaction(
		Effect.gen(function* () {
			const [removed] = yield* query((db) =>
				db
					.delete(linkedComputer)
					.where(
						and(
							eq(linkedComputer.id, linkedComputerId),
							eq(linkedComputer.memberId, member.member),
						),
					)
					.returning({ id: linkedComputer.id }),
			);
			if (!removed) return yield* new ResourceHidden({ resource: "linked computer" });
			yield* notify(removed.id);
		}),
	);
