import { PgClient } from "@effect/sql-pg";
import { type DomainError, userText } from "@sugabots/errors";
import { Deferred, Duration, Effect, ErrorReporter, Fiber, Queue, Schema } from "effect";
import { Ids } from "../ids/ids.ts";

const RECONNECT_DELAY = Duration.seconds(1);
const PROBE_TIMEOUT = Duration.seconds(5);

/**
 * LISTEN needs a direct pool. Probe each connection before relying on it:
 * a transaction pooler can accept LISTEN without delivering its notices.
 */
export const postgresNoticeListener = Effect.gen(function* () {
	const client = yield* PgClient.PgClient;
	const ids = yield* Ids.Service;
	const context = yield* Effect.context<never>();
	const runPromise = Effect.runPromiseWith(context);

	return async ({
		notificationName,
		probePayload,
		receive,
		onReady = Effect.void,
		log,
		awaitFirstProbe = true,
	}: {
		notificationName: string;
		probePayload: (id: string) => string;
		receive: (payload: string) => Effect.Effect<void>;
		onReady?: Effect.Effect<void>;
		log: (message: string, cause: unknown) => void;
		/** Consumers with a scan fallback can start serving before LISTEN is ready. */
		awaitFirstProbe?: boolean;
	}): Promise<() => Promise<void>> => {
		const listening = Deferred.makeUnsafe<void, unknown>();
		const connection = Effect.scoped(
			Effect.gen(function* () {
				const notifications = yield* client.listen(notificationName);
				const probe = probePayload(yield* ids.random);
				const take = Effect.map(Queue.take(notifications), ({ payload }) => payload);
				yield* Effect.gen(function* () {
					yield* client.notify(notificationName, probe);
					while (true) {
						const payload = yield* take;
						if (payload === probe) return;
						yield* receive(payload);
					}
				}).pipe(
					Effect.timeoutOrElse({
						duration: PROBE_TIMEOUT,
						orElse: () => Effect.fail(new NoticesNotHeard({ notificationName })),
					}),
				);
				yield* onReady;
				yield* Deferred.succeed(listening, undefined);
				return yield* Effect.forever(Effect.flatMap(take, receive));
			}),
		);
		const relaying = Effect.forever(
			connection.pipe(
				Effect.catchCause((cause) =>
					Effect.gen(function* () {
						if (awaitFirstProbe && (yield* Deferred.failCause(listening, cause))) return;
						log(`Postgres LISTEN connection lost on ${notificationName}`, cause);
						yield* Effect.sleep(RECONNECT_DELAY);
					}),
				),
			),
		);

		const fiber = Effect.runForkWith(context)(relaying);
		if (awaitFirstProbe) {
			try {
				await runPromise(Deferred.await(listening));
			} catch (cause) {
				await runPromise(Fiber.interrupt(fiber));
				throw cause;
			}
		}
		return () => runPromise(Fiber.interrupt(fiber));
	};
});

export class NoticesNotHeard
	extends Schema.TaggedError<NoticesNotHeard>()("NoticesNotHeard", {
		notificationName: Schema.String,
	})
	implements DomainError
{
	readonly isRetryable = false;
	override readonly [ErrorReporter.severity] = "Warn" as const;
	override get message() {
		return `LISTEN on ${this.notificationName} hears nothing. Set DATABASE_DIRECT_URL to a direct connection to Postgres.`;
	}
	get userMessage() {
		return userText`Live updates are unavailable. Refresh to see the latest changes.`;
	}
}
