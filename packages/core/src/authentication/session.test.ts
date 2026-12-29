import { streamEvent, userStream } from "@sugabots/contracts";
import { eq } from "drizzle-orm";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { query, transaction } from "../database/database.ts";
import { EventBus } from "../database/events/bus.ts";
import { EventOutbox } from "../database/events/outbox.ts";
import { postgresEventRelay } from "../database/events/relay.ts";
import { EventStore } from "../database/events/store.ts";
import { session } from "../database/schema.ts";
import { closeDatabase, databaseForTests, onDatabase, runOnPostgres } from "../database/testing.ts";
import { createTestUser } from "../database/workspace.test-support.ts";
import { seedSession } from "./seed.test-support.ts";
import { type CookieSession, expiryOf, SessionAuthentication } from "./session.ts";

/** `Methods` with better-auth's reading of each request's cookie already given. */
type WithCookie<Methods> = {
	readonly [Name in keyof Methods]: Methods[Name] extends (
		headers: Headers,
	) => Effect.Effect<infer A, infer E, SessionAuthentication.Cookies>
		? (headers: Headers) => Effect.Effect<A, E>
		: never;
};

describe("SessionAuthentication", () => {
	/** What better-auth's cookie, or its cookie cache, says the request carries. */
	let cookie: CookieSession | undefined;
	let auth: WithCookie<SessionAuthentication.Interface>;

	beforeAll(async () => {
		const service = await runOnPostgres(
			Effect.provide(SessionAuthentication.Service, SessionAuthentication.layer),
		);
		const withCookie = Effect.provideService(SessionAuthentication.Cookies, {
			read: () => Effect.sync(() => cookie),
		});
		auth = {
			authenticate: (headers) => withCookie(service.authenticate(headers)),
		};
	});

	afterAll(async () => {
		await closeDatabase();
	});

	const bearer = (token: string) => new Headers({ authorization: `Bearer ${token}` });

	it("authenticates a bearer token as its session's user, with the session's id", async () => {
		cookie = undefined;
		const { id: userId } = await createTestUser();
		const signedIn = await seedSession(userId);

		const principal = await runOnPostgres(auth.authenticate(bearer(signedIn.token)));

		expect(principal._tag).toBe("UserSession");
		expect(principal.userId).toBe(userId);
		expect(principal.session).toBe(signedIn.id);
	});

	it("refuses a bearer token that is expired or names no session, even with a good cookie", async () => {
		const { id: userId } = await createTestUser();
		const expired = await seedSession(userId, -60);
		const good = await seedSession(userId);
		cookie = { session: good.id, userId };

		await expect(runOnPostgres(auth.authenticate(bearer(expired.token)))).rejects.toBeInstanceOf(
			SessionAuthentication.SessionInvalid,
		);
		await expect(
			runOnPostgres(auth.authenticate(bearer("token-nobody-has"))),
		).rejects.toBeInstanceOf(SessionAuthentication.SessionInvalid);
	});

	it("uses the same expiry boundary for bearer, cookie and session rechecks", async () => {
		const { id: userId } = await createTestUser();
		const signedIn = await seedSession(userId);
		const expiresAt = Date.UTC(2030, 0, 1);
		await onDatabase((db) =>
			db
				.update(session)
				.set({ expiresAt: new Date(expiresAt) })
				.where(eq(session.id, signedIn.id)),
		);
		cookie = { session: signedIn.id, userId };

		const results = await runOnPostgres(
			Effect.gen(function* () {
				yield* TestClock.setTime(expiresAt - 1);
				const principal = yield* auth.authenticate(bearer(signedIn.token));
				const before = yield* expiryOf(principal);
				yield* TestClock.adjust(1);
				const bearerAtExpiry = yield* Effect.result(auth.authenticate(bearer(signedIn.token)));
				const cookieAtExpiry = yield* Effect.result(auth.authenticate(new Headers()));
				const recheckAtExpiry = yield* expiryOf(principal);
				return { before, bearerAtExpiry, cookieAtExpiry, recheckAtExpiry };
			}).pipe(Effect.provide(TestClock.layer())),
		);

		expect(results.before).toEqual(new Date(expiresAt));
		expect(results.bearerAtExpiry).toMatchObject({
			_tag: "Failure",
			failure: { _tag: "SessionInvalid" },
		});
		expect(results.cookieAtExpiry).toMatchObject({
			_tag: "Failure",
			failure: { _tag: "SessionInvalid" },
		});
		expect(results.recheckAtExpiry).toBeUndefined();
	});

	it("refuses a new request after its cached session was revoked", async () => {
		const { id: userId } = await createTestUser();
		const signedIn = await seedSession(userId);
		cookie = { session: signedIn.id, userId };

		expect(await runOnPostgres(auth.authenticate(new Headers()))).toMatchObject({
			userId,
			session: signedIn.id,
		});
		await onDatabase((db) => db.delete(session).where(eq(session.id, signedIn.id)));

		await expect(runOnPostgres(auth.authenticate(new Headers()))).rejects.toBeInstanceOf(
			SessionAuthentication.SessionInvalid,
		);
	});

	it("rejects a session that finished signing in after suspension ended the other sessions", async () => {
		const { id: userId } = await createTestUser({ banned: true });
		const late = await seedSession(userId);
		cookie = { session: late.id, userId };

		for (const headers of [new Headers(), bearer(late.token)]) {
			await expect(runOnPostgres(auth.authenticate(headers))).rejects.toBeInstanceOf(
				SessionAuthentication.SessionInvalid,
			);
		}
	});

	it("refuses a request with neither a good cookie nor a bearer token", async () => {
		cookie = undefined;

		await expect(runOnPostgres(auth.authenticate(new Headers()))).rejects.toBeInstanceOf(
			SessionAuthentication.SessionInvalid,
		);
		await expect(
			runOnPostgres(auth.authenticate(new Headers({ authorization: "Basic abc" }))),
		).rejects.toBeInstanceOf(SessionAuthentication.SessionInvalid);
	});

	it("refuses a request whose session expired, or whose cookie names another user", async () => {
		const { id: userId } = await createTestUser();
		const { id: otherId } = await createTestUser();
		const expired = await seedSession(userId, -60);
		const good = await seedSession(userId);

		cookie = { session: expired.id, userId };
		await expect(runOnPostgres(auth.authenticate(new Headers()))).rejects.toBeInstanceOf(
			SessionAuthentication.SessionInvalid,
		);

		cookie = { session: good.id, userId: otherId };
		await expect(runOnPostgres(auth.authenticate(new Headers()))).rejects.toBeInstanceOf(
			SessionAuthentication.SessionInvalid,
		);
	});

	it("tells the user's streams, in every process, once a session is deleted", async () => {
		const { id: userId } = await createTestUser();
		const signedIn = await seedSession(userId);
		const store = await runOnPostgres(EventStore.make);
		const relay = await databaseForTests.runPromise(postgresEventRelay(store));
		let listening: Promise<unknown> = Promise.resolve();
		const bus = EventBus.inProcess({
			relay: {
				broadcast: relay.broadcast,
				listen: (receive) => {
					const stop = relay.listen(receive);
					listening = stop;
					return stop;
				},
			},
		});
		const stop = new AbortController();
		try {
			await listening;
			const deliveries = bus.subscribe(userStream(userId), { signal: stop.signal });
			const received = deliveries[Symbol.asyncIterator]().next();

			await onDatabase((db) => db.delete(session).where(eq(session.id, signedIn.id)));

			const { value } = await received;
			expect(value).toEqual({
				seq: expect.any(Number),
				event: streamEvent("session.ended", { sessionId: signedIn.id }),
			});
		} finally {
			stop.abort();
			await bus.close();
		}
	});

	it("replays session and user events only after the transaction commits", async () => {
		const { id: userId } = await createTestUser();
		const ending = await seedSession(userId);
		const stillSignedIn = await seedSession(userId);
		const stream = userStream(userId);
		const store = await runOnPostgres(EventStore.make);
		const bus = EventBus.inProcess();
		const ended = streamEvent("session.ended", { sessionId: ending.id });
		const told = streamEvent("approvals.changed", { toolCallId: crypto.randomUUID() });
		const change = Effect.flatMap(
			EventOutbox.make.pipe(Effect.provideService(EventBus.Service, bus)),
			(outbox) =>
				Effect.gen(function* () {
					yield* outbox.publish([{ stream, event: told }]);
					yield* query((db) => db.delete(session).where(eq(session.id, ending.id)));
				}),
		);
		const cursor = (await store.latest([stream])).get(stream) ?? 0;
		const replayed = async () =>
			(await store.replay(stream, EventStore.afterCursor(cursor), 3)).map(({ event }) => event);

		try {
			await expect(
				runOnPostgres(transaction(change.pipe(Effect.andThen(Effect.fail("rolled back"))))),
			).rejects.toBe("rolled back");
			expect(await replayed()).toEqual([]);

			await runOnPostgres(transaction(change));
			const committed = await replayed();
			expect(committed).toHaveLength(2);
			expect(committed).toEqual(expect.arrayContaining([ended, told]));
			expect(committed).not.toContainEqual(
				streamEvent("session.ended", { sessionId: stillSignedIn.id }),
			);
		} finally {
			await bus.close();
		}
	});
});
