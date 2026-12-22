export * as SessionAuthentication from "./session.ts";

import { type DomainError, userText } from "@sugabots/errors";
import { and, eq, gt, type SQL, sql } from "drizzle-orm";
import { Context, DateTime, Effect, ErrorReporter, Layer, Schema } from "effect";
import { query, serviceOperations } from "../database/database.ts";
import { session } from "../database/schema.ts";
import { authenticated, type UserSession } from "../principal.ts";
import { processLayer, Tier } from "../tiers.ts";

/**
 * The authenticator for a user's session: the HTTP API's, the event
 * stream's and the desktop viewer's way in. A request carries better-auth's
 * session cookie, or the session's token as a bearer.
 *
 * Each request is admitted from an unexpired session row, even when
 * better-auth reads the cookie from its cache.
 *
 * Each call takes better-auth's reading of the request's cookie as
 * {@link Cookies}, which the entrypoint provides for that request.
 */
export interface Interface {
	/** The unexpired session `headers` carry, read from its row. */
	readonly authenticate: (headers: Headers) => Effect.Effect<UserSession, SessionInvalid, Cookies>;
}

export class Service extends Context.Service<Service, Interface>()(
	"@sugabots/core/SessionAuthentication",
) {
	declare readonly [Tier]: "process";
}

/**
 * better-auth's reading of one request's session cookie, which it signs and
 * caches. The entrypoint provides it from better-auth, which owns sessions,
 * for each request it authenticates, so better-auth reads a request's cookie
 * once however much else the entrypoint takes from that reading; core only
 * builds the principal from what it found.
 *
 * @effect-leakable-service
 */
export interface CookiesInterface {
	/** The session whose cookie `headers` carry, or `undefined` when they carry no good one. */
	readonly read: (headers: Headers) => Effect.Effect<CookieSession | undefined>;
}

export class Cookies extends Context.Service<Cookies, CookiesInterface>()(
	"@sugabots/core/SessionAuthentication/Cookies",
) {
	declare readonly [Tier]: "request";
}

/** A session as better-auth's cookie, or its cookie cache, names it. */
export interface CookieSession {
	readonly session: string;
	readonly userId: string;
}

export const make = Effect.gen(function* () {
	const operation = yield* serviceOperations<Interface>("SessionAuthentication");

	/** Always match the credential. An expiration check alone could select another user. */
	const sessionWhere = (...conditions: [SQL, ...SQL[]]) =>
		Effect.flatMap(activeSession, (unexpired) =>
			query((db) =>
				db
					.select({ session: session.id, userId: session.userId })
					.from(session)
					.where(and(...conditions, unexpired))
					.limit(1),
			),
		).pipe(
			Effect.flatMap(([row]) =>
				row ? Effect.succeed(authenticated.userSession(row)) : Effect.fail(new SessionInvalid()),
			),
		);

	const fromCookie = (headers: Headers) =>
		Effect.gen(function* () {
			const cookies = yield* Cookies;
			const found = yield* cookies.read(headers);
			if (!found) return yield* Effect.fail(new SessionInvalid());
			return found;
		});

	return Service.of({
		authenticate: (headers) =>
			operation(
				"authenticate",
				Effect.gen(function* () {
					const token = bearerTokenIn(headers);
					if (token !== undefined) return yield* sessionWhere(eq(session.token, token));
					const cached = yield* fromCookie(headers);
					return yield* sessionWhere(
						eq(session.id, cached.session),
						eq(session.userId, cached.userId),
					);
				}),
			),
	});
});

export const layerNoDeps = processLayer(Layer.effect(Service, make));

export const layer = layerNoDeps;

/**
 * Only for a workspace reached over the private binding. Its Cookies
 * service reads the identity already checked against the directory's
 * session row. Never use an inbound bearer token as a workspace identity.
 */
export const directoryLayer = processLayer(
	Layer.succeed(
		Service,
		Service.of({
			authenticate: (headers) =>
				Effect.gen(function* () {
					const cookies = yield* Cookies;
					const principal = yield* cookies.read(headers);
					if (!principal) return yield* new SessionInvalid();
					return authenticated.userSession(principal);
				}),
		}),
	),
);

const activeSession = Effect.map(DateTime.nowAsDate, (now) => gt(session.expiresAt, now));

const matchesActiveSession = (principal: UserSession) =>
	Effect.map(activeSession, (unexpired) =>
		and(eq(session.id, principal.session), eq(session.userId, principal.userId), unexpired),
	);

/** Check the session in the same query as the resource about to be delivered. */
export const activeSessionExists = (principal: UserSession) =>
	Effect.map(
		matchesActiveSession(principal),
		(where) => sql`exists (select 1 from ${session} where ${where})`,
	);

/** The session's current expiry, or nothing if it expired or was revoked. */
export const expiryOf = (principal: UserSession) =>
	Effect.flatMap(matchesActiveSession(principal), (where) =>
		query((db) =>
			db.select({ expiresAt: session.expiresAt }).from(session).where(where).limit(1),
		).pipe(Effect.map(([row]) => row?.expiresAt)),
	);

/**
 * The token of an `Authorization: Bearer` header: the session's token, as
 * better-auth's bearer plugin hands it out. `undefined` when there is no such
 * header, so the cookie is read instead.
 */
export function bearerTokenIn(headers: Headers): string | undefined {
	const match = /^Bearer\s+(\S+)\s*$/i.exec(headers.get("authorization") ?? "");
	return match?.[1];
}

/** No session, an expired or revoked one, or a token or cookie that names none. */
export class SessionInvalid
	extends Schema.TaggedError<SessionInvalid>()("SessionInvalid", {})
	implements DomainError
{
	readonly isRetryable = false;
	override readonly [ErrorReporter.severity] = "Info" as const;
	override get message() {
		return "The request carries no unexpired session";
	}
	get userMessage() {
		return userText`You're signed out. Sign in again to carry on`;
	}
}
