import { EVENT_VERSION, type EventStream, streamEvent } from "@sugabots/contracts";
import { eq } from "drizzle-orm";
import { Data, Effect } from "effect";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { batchedBeforeCommit, query, transaction } from "../database.ts";
import { event } from "../schema.ts";
import { closeDatabase, runOnDatabase } from "../testing.ts";
import { EventBus } from "./bus.ts";
import { type CommittedEvent, EventOutbox, type PendingEvent } from "./outbox.ts";
import { EventStore } from "./store.ts";

class Abandoned extends Data.TaggedError("Abandoned") {}

/**
 * EventOutbox stores events in the transaction that publishes them and sends
 * them to the bus after commit. Readers replay each stream in commit order.
 */

describe("the event outbox", () => {
	const bus = {
		...EventBus.inProcess(),
		publishCommitted: vi.fn(async (_events: CommittedEvent[]) => {}),
	};
	let publish: EventOutbox.Interface["publish"];
	let deliverEndedSessions: EventOutbox.Interface["deliverEndedSessions"];
	let stream: EventStream;

	beforeAll(async () => {
		({ publish, deliverEndedSessions } = await runOnDatabase(
			EventOutbox.make.pipe(Effect.provideService(EventBus.Service, bus)),
		));
	});

	afterAll(closeDatabase);

	beforeEach(() => {
		bus.publishCommitted.mockClear();
		// Per test, so what a previous test left in the database cannot affect the result.
		stream = `chat:${crypto.randomUUID()}`;
	});

	/** A durable event carrying a marker, so a delivery can be told from another. */
	const marked = (n: number): PendingEvent => ({
		stream,
		event: { v: EVENT_VERSION, type: "tool_call.completed", n },
	});

	/** What each `publishCommitted` call carried, in the order the calls came. */
	const deliveries = () => bus.publishCommitted.mock.calls.map(([events]) => events);

	const storedRows = () =>
		runOnDatabase(
			query((db) => db.select({ seq: event.seq }).from(event).where(eq(event.stream, stream))),
		);

	it("reaches the bus only once the transaction has committed", async () => {
		let deliveredBeforeCommit = -1;

		await runOnDatabase(
			transaction(
				Effect.gen(function* () {
					yield* publish([marked(1)]);
					deliveredBeforeCommit = bus.publishCommitted.mock.calls.length;
				}),
			),
		);

		expect(deliveredBeforeCommit).toBe(0);
		const [[committed] = []] = deliveries();
		expect(committed).toMatchObject({ stream, event: { type: "tool_call.completed", n: 1 } });
		expect(await storedRows()).toEqual([{ seq: committed?.seq }]);
	});

	it("numbers the events of one publish in the order given, each with its own row", async () => {
		await runOnDatabase(publish([marked(1), marked(2), marked(3)]));

		const [committed = []] = deliveries();
		expect(committed.map(({ event }) => event.n)).toEqual([1, 2, 3]);
		const seqs = committed.map(({ seq }) => seq);
		expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
		expect((await storedRows()).map(({ seq }) => seq).sort((a, b) => a - b)).toEqual(seqs);
		const stored = await runOnDatabase(
			query((db) =>
				db
					.select({ seq: event.seq, payload: event.payload })
					.from(event)
					.where(eq(event.stream, stream)),
			),
		);
		for (const { seq, event: published } of committed) {
			expect(stored.find((row) => row.seq === seq)?.payload).toMatchObject({ n: published.n });
		}
	});

	it("neither delivers nor keeps what a rolled-back transaction published", async () => {
		await expect(
			runOnDatabase(
				transaction(
					Effect.gen(function* () {
						yield* publish([marked(1)]);
						return yield* new Abandoned();
					}),
				),
			),
		).rejects.toBeInstanceOf(Abandoned);

		expect(bus.publishCommitted).not.toHaveBeenCalled();
		expect(await storedRows()).toEqual([]);
	});

	it("stores a stream's events in commit order when transactions overlap", async () => {
		let releaseFirst = () => {};
		const holdFirst = new Promise<void>((resolve) => {
			releaseFirst = resolve;
		});
		let firstInserted = () => {};
		const inserted = new Promise<void>((resolve) => {
			firstInserted = resolve;
		});
		// Flushed after the outbox's own batch, so the first transaction holds
		// its row while it waits to commit.
		const holdBeforeCommit = batchedBeforeCommit(() =>
			Effect.sync(firstInserted).pipe(Effect.andThen(Effect.promise(() => holdFirst))),
		);

		const first = runOnDatabase(
			transaction(
				Effect.gen(function* () {
					yield* publish([marked(1)]);
					yield* holdBeforeCommit([true]);
				}),
			),
		);
		await inserted;

		// The second waits for the first to commit rather than taking a later
		// seq and committing earlier.
		let secondCommitted = false;
		const second = runOnDatabase(transaction(publish([marked(2)]))).then(() => {
			secondCommitted = true;
		});
		try {
			await new Promise((resolve) => setTimeout(resolve, 50));
			expect(secondCommitted).toBe(false);
		} finally {
			releaseFirst();
		}
		await Promise.all([first, second]);

		const store = await runOnDatabase(EventStore.make);
		const replayed = await store.replay(stream, 0, 3);
		const deliveredBySequence = deliveries()
			.flat()
			.sort((a, b) => a.seq - b.seq);
		expect(replayed.map(({ event }) => event.n)).toEqual([1, 2]);
		expect(deliveredBySequence).toEqual(replayed.map((row) => ({ stream, ...row })));
	});

	it("stores what a transaction publishes in several batches together", async () => {
		const other: EventStream = `chat:${crypto.randomUUID()}`;
		await runOnDatabase(
			transaction(
				Effect.gen(function* () {
					yield* publish([marked(1)]);
					yield* publish([{ ...marked(2), stream: other }]);
				}),
			),
		);

		const delivered = deliveries().map((committed) => committed.map(({ event }) => event.n));
		expect(delivered).toEqual([[1, 2]]);
	});

	it("stores more events than one statement takes, in the order given", async () => {
		const many = Array.from({ length: 70 }, (_, n) => marked(n));
		await runOnDatabase(publish(many));

		const [committed = []] = deliveries();
		expect(committed.map(({ event }) => event.n)).toEqual(many.map(({ event }) => event.n));
		const store = await runOnDatabase(EventStore.make);
		expect((await store.replay(stream, 0, 100)).map(({ event }) => event.n)).toEqual(
			many.map(({ event }) => event.n),
		);
	});

	describe("sessions the database ended", () => {
		/** Stores a `session.ended` as the database does when a session row is deleted. */
		const endSession = (sessionId: string) =>
			query((db) =>
				db
					.insert(event)
					.values({
						stream,
						type: "session.ended",
						payload: streamEvent("session.ended", { sessionId }),
					})
					.returning({ seq: event.seq }),
			).pipe(Effect.map(([row]) => row?.seq ?? 0));

		it("are delivered once asked for, after the commit", async () => {
			let deliveredBeforeCommit = -1;
			const seq = await runOnDatabase(
				transaction(
					Effect.gen(function* () {
						const seq = yield* endSession("s1");
						yield* deliverEndedSessions;
						deliveredBeforeCommit = bus.publishCommitted.mock.calls.length;
						return seq;
					}),
				),
			);

			expect(deliveredBeforeCommit).toBe(0);
			expect(deliveries()).toEqual([
				[{ stream, seq, event: streamEvent("session.ended", { sessionId: "s1" }) }],
			]);

			await runOnDatabase(deliverEndedSessions);
			expect(deliveries()).toHaveLength(1);
		});

		it("are delivered before the events the outbox stored after them", async () => {
			await runOnDatabase(
				transaction(
					Effect.gen(function* () {
						yield* endSession("s2");
						yield* publish([marked(1)]);
					}),
				),
			);

			expect(
				deliveries()
					.flat()
					.map(({ event }) => event.type),
			).toEqual(["session.ended", "tool_call.completed"]);
		});

		it("are not delivered when the transaction rolls back", async () => {
			await expect(
				runOnDatabase(
					transaction(
						Effect.gen(function* () {
							yield* endSession("s3");
							yield* deliverEndedSessions;
							return yield* new Abandoned();
						}),
					),
				),
			).rejects.toBeInstanceOf(Abandoned);
			await runOnDatabase(deliverEndedSessions);

			expect(bus.publishCommitted).not.toHaveBeenCalled();
		});
	});
});
