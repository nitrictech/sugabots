import { PgClient } from "@effect/sql-pg";
import type { EventStream, StreamEvent } from "@sugabots/contracts";
import { Effect } from "effect";
import { Ids } from "../../ids/ids.ts";
import { postgresNoticeListener } from "../notices.ts";

export { NoticesNotHeard } from "../notices.ts";

import type { EventBus } from "./bus.ts";
import type { EventStore } from "./store.ts";

/**
 * How one process's deliveries reach the subscribers of another.
 *
 * Every API process has its own bus, and any of them may run the workflow
 * that makes a change. Without a relay a client streaming from one process,
 * or a tool waiting in it, never hears about a turn another process ran. It
 * carries deliveries over Postgres: `NOTIFY` for the wake-up, and the `event`
 * table for a payload too large to carry.
 */
export interface EventRelay {
	/** Tells every other process about a delivery this one has already made locally. */
	broadcast(stream: EventStream, delivery: EventBus.Delivery): Promise<void>;
	/**
	 * Hands over what other processes broadcast, until the returned function is
	 * called. Resolves once listening, so nothing published after that is missed.
	 */
	listen(
		receive: (stream: EventStream, delivery: EventBus.Delivery) => void,
	): Promise<() => Promise<void>>;
}

/**
 * The Postgres notification channel every process listens on. The database
 * notifies it too, of the `session.ended` events its `session_ended` trigger
 * stores, as from `database`.
 */
const NOTIFY_CHANNEL = "sugabots_events";

/**
 * Postgres caps a notification payload at 8000 bytes. Under this a delivery
 * travels whole; over it, a durable event travels as its `seq` and is read
 * back from the store, and an ephemeral one is not relayed at all.
 */
const MAX_NOTICE_BYTES = 7_000;

/** What travels in a notification. `event` is absent when it did not fit. */
interface Notice {
	from: string;
	stream: EventStream;
	seq?: number;
	event?: StreamEvent;
}

/** What a process sends itself once listening, to prove notices reach it. */
interface Probe {
	from: string;
	probe: string;
}

/**
 * The relay over the pool it is given, which must reach Postgres directly
 * rather than through a transaction pooler. Listening holds one of the pool's
 * connections for as long as it runs, and fails with `NoticesNotHeard` when
 * that connection hears nothing; broadcasting borrows one per notice.
 * Its methods are promises because the bus is, so it keeps the context it
 * was built in to run on.
 */
export const postgresEventRelay = (
	store: Pick<EventStore.Interface, "replay">,
	{ log = console.error }: { log?: (message: string, cause: unknown) => void } = {},
): Effect.Effect<EventRelay, never, PgClient.PgClient | Ids.Service> =>
	Effect.gen(function* () {
		const client = yield* PgClient.PgClient;
		const listen = yield* postgresNoticeListener;
		const ids = yield* Ids.Service;
		const context = yield* Effect.context<never>();
		const runPromise = Effect.runPromiseWith(context);
		/** Identifies this process, so it can ignore its own notices coming back. */
		const origin = yield* ids.random;

		return {
			async broadcast(stream, delivery) {
				const whole: Notice = { from: origin, stream, seq: delivery.seq, event: delivery.event };
				let notice = JSON.stringify(whole);
				if (Buffer.byteLength(notice) > MAX_NOTICE_BYTES) {
					if (delivery.seq === undefined) {
						// A delta this large is rare, and the durable event that follows
						// it carries the whole text anyway.
						return;
					}
					notice = JSON.stringify({ from: origin, stream, seq: delivery.seq } satisfies Notice);
				}
				await runPromise(client.notify(NOTIFY_CHANNEL, notice));
			},

			async listen(receive) {
				async function deliverNotice(payload: string, signal: AbortSignal) {
					const notice = JSON.parse(payload) as Notice | Probe;
					if ("probe" in notice) return;
					if (notice.from === origin) return;
					const event = notice.event ?? (await storedEvent(notice, signal));
					if (!event) return;
					receive(notice.stream, notice.seq === undefined ? { event } : { seq: notice.seq, event });
				}

				async function storedEvent(
					{ stream, seq }: Notice,
					signal: AbortSignal,
				): Promise<StreamEvent | undefined> {
					if (seq === undefined) return undefined;
					const [stored] = await store.replay(stream, seq - 1, 1, signal);
					return stored?.seq === seq ? stored.event : undefined;
				}

				return listen({
					notificationName: NOTIFY_CHANNEL,
					probePayload: (probe) => JSON.stringify({ from: origin, probe } satisfies Probe),
					receive: (payload) =>
						Effect.promise((signal) =>
							deliverNotice(payload, signal).catch((cause) => {
								if (!signal.aborted) log("Relaying an event from another process failed", cause);
							}),
						),
					log,
				});
			},
		} satisfies EventRelay;
	});
