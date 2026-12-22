export * as EventOutbox from "./outbox.ts";

import type { DurableEventType, EventStream, StreamEvent } from "@sugabots/contracts";
import { and, asc, eq, gt, lte, max } from "drizzle-orm";
import { Context, Effect, Layer, Semaphore } from "effect";
import { processLayer, Tier } from "../../tiers.ts";
import {
	afterCommit,
	batchedBeforeCommit,
	Database,
	type Executor,
	query,
	transaction,
} from "../database.ts";
import { event } from "../schema.ts";
import { EventBus } from "./bus.ts";

/**
 * Records events on the current transaction and delivers them once it
 * commits. A durable event is a row in the `event` table plus a delivery to
 * whoever is listening: the row commits or rolls back with the change it
 * describes, and the delivery waits for the commit, so a subscriber is never
 * told about a change that then rolled back.
 */
export interface Interface {
	readonly publish: (pending: readonly PendingEvent[]) => Effect.Effect<void, never, Database>;
	/**
	 * Delivers the `session.ended` events the database stored itself, when it
	 * deleted a session row, that no subscriber has been handed yet. Inside a
	 * transaction it waits for the commit. Cheap when there are none: it reads
	 * the newest `seq` and stops.
	 */
	readonly deliverEndedSessions: Effect.Effect<void, never, Database>;
}

export class Service extends Context.Service<Service, Interface>()("@sugabots/core/EventOutbox") {
	declare readonly [Tier]: "process";
}

/**
 * An outbox whose events are delivered through the process's bus. Everything
 * a transaction publishes is stored together, just before it commits (see
 * `appendEvents`).
 *
 * The database stores a `session.ended` itself whenever a session row is
 * deleted, by whatever deletes it. Those rows take `seq`s between the ones the
 * outbox hands out, so the outbox keeps the highest `seq` it has delivered or
 * looked past, and delivers what the database stored below an event before
 * delivering the event.
 */
/** A workspace copies member events to the directory from a durable
 * queue. This wake only reduces delivery latency after a commit.
 */
export const MemberEvents = Context.Reference<(() => void) | undefined>(
	"@sugabots/core/EventOutbox/MemberEvents",
	{
		defaultValue: () => undefined,
	},
);

export const make = Effect.gen(function* () {
	const memberEvents = yield* MemberEvents;
	const bus = yield* EventBus.Service;
	const database = yield* Database;
	const delivering = yield* Semaphore.make(1);
	let checkedThrough = yield* newestSeq;

	/**
	 * Starts handing the bus the `session.ended` rows stored after
	 * `checkedThrough`, up to `through`, returning the deliveries it started.
	 */
	const startEndedSessionsThrough = (through: number) =>
		Effect.gen(function* () {
			const started: Promise<void>[] = [];
			while (checkedThrough < through) {
				const after = checkedThrough;
				const rows = yield* query((db) => endedSessionsAfter(db, after, through));
				const last = rows.at(-1);
				checkedThrough = rows.length < ENDED_SESSIONS_BATCH || !last ? through : last.seq;
				if (rows.length > 0) {
					started.push(
						bus.publishCommitted(
							rows.map(({ seq, stream, payload }) => ({
								seq,
								stream: stream as EventStream,
								event: payload as PendingEvent["event"],
							})),
						),
					);
				}
			}
			return started;
		});

	/**
	 * Starts the deliveries `start` makes in `seq` order, one caller at a time,
	 * then waits for them outside that order. The bus hands events to its
	 * subscribers as it is called, so starting them in order keeps each stream
	 * in order, and a delivery that stalls holds up none committed after it.
	 */
	const deliverInOrder = (start: Effect.Effect<Promise<void>[], never, Database>) =>
		delivering
			.withPermits(1)(start)
			.pipe(
				Effect.flatMap((started) => Effect.promise(() => Promise.all(started))),
				Effect.asVoid,
				Effect.provideService(Database, database),
			);

	const deliverCommitted = (committed: readonly CommittedEvent[]) =>
		deliverInOrder(
			Effect.gen(function* () {
				const first = committed[0];
				const last = committed.at(-1);
				if (!first || !last) return [];
				const started = yield* startEndedSessionsThrough(first.seq - 1);
				started.push(bus.publishCommitted([...committed]));
				if (memberEvents && committed.some((row) => row.stream.startsWith("member:")))
					memberEvents();
				checkedThrough = Math.max(checkedThrough, last.seq);
				return started;
			}),
		);

	const appendBeforeCommit = batchedBeforeCommit((pending: readonly PendingEvent[]) =>
		Effect.gen(function* () {
			const committed = yield* query((db) => appendEvents(db, pending));
			yield* afterCommit(deliverCommitted(committed));
		}),
	);

	const deliverEndedSessions = afterCommit(
		deliverInOrder(Effect.flatMap(newestSeq, startEndedSessionsThrough)),
	);

	return Service.of({
		publish: (pending) => transaction(appendBeforeCommit(pending)),
		deliverEndedSessions,
	});
});

export const layer = processLayer(Layer.effect(Service, make));

export interface PendingEvent {
	stream: EventStream;
	event: StreamEvent & { type: DurableEventType };
}

export interface CommittedEvent extends PendingEvent {
	/** The row's position in the `event` table, and the SSE id clients resume from. */
	seq: number;
}

/** Rows per insert: three parameters each, under the 100 a statement takes. */
const APPEND_BATCH = 32;

const ENDED_SESSIONS_BATCH = 100;

const newestSeq = Effect.map(
	query((db) => db.select({ seq: max(event.seq) }).from(event)),
	([row]) => row?.seq ?? 0,
);

const endedSessionsAfter = (db: Executor, after: number, through: number) =>
	db
		.select({ seq: event.seq, stream: event.stream, payload: event.payload })
		.from(event)
		.where(and(gt(event.seq, after), lte(event.seq, through), eq(event.type, "session.ended")))
		.orderBy(asc(event.seq))
		.limit(ENDED_SESSIONS_BATCH);

/**
 * Inserts the rows in the order given. The database runs one transaction at
 * a time, so a stream's events commit in the order of their `seq` without
 * locks, and `seq`s rise in the order the rows were inserted.
 */
const appendEvents = Effect.fn("EventOutbox.appendEvents")(function* (
	db: Executor,
	pending: readonly PendingEvent[],
) {
	const seqs: number[] = [];
	for (let start = 0; start < pending.length; start += APPEND_BATCH) {
		const rows = pending
			.slice(start, start + APPEND_BATCH)
			.map(({ stream, event: payload }) => ({ stream, type: payload.type, payload }));
		const inserted = yield* db.insert(event).values(rows).returning({ seq: event.seq });
		// SQLite does not promise RETURNING's order, only that the rows of one insert take rising `seq`s.
		seqs.push(...inserted.map(({ seq }) => seq).sort((first, second) => first - second));
	}
	return pending.map((pendingEvent, index): CommittedEvent => {
		const seq = seqs[index];
		if (seq === undefined) throw new Error(`Storing a ${pendingEvent.event.type} returned no row`);
		return { ...pendingEvent, seq };
	});
});
