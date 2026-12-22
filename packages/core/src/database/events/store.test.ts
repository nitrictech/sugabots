import {
	type DurableEventType,
	EVENT_VERSION,
	type EventStream,
	type StreamEvent,
} from "@sugabots/contracts";
import { eq, sql } from "drizzle-orm";
import { Effect } from "effect";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { event } from "../schema.ts";
import { closeDatabase, onDatabase, runOnDatabase } from "../testing.ts";
import { EventBus } from "./bus.ts";
import { type CommittedEvent, EventOutbox } from "./outbox.ts";
import { EventStore } from "./store.ts";
import { inMemoryEventStore } from "./testing.ts";

/**
 * Both stores, against the same cases.
 *
 * The memory one is what every other test in the tree turns on, so the pair has
 * to behave alike or those tests prove nothing about production.
 */

const DAY_MS = 24 * 60 * 60_000;

type DurableEvent = StreamEvent & { type: DurableEventType };

function rawEvent(type: DurableEventType, data: Record<string, unknown> = {}): DurableEvent {
	return { ...data, v: EVENT_VERSION, type };
}

/** Stores events through the outbox, as production does, and says what each was numbered. */
async function storedThroughOutbox(stream: EventStream, stored: DurableEvent): Promise<number> {
	let committed: CommittedEvent[] = [];
	const bus = {
		...EventBus.inProcess(),
		publishCommitted: async (events: CommittedEvent[]) => {
			committed = events;
		},
	};
	const outbox = await runOnDatabase(
		EventOutbox.make.pipe(Effect.provideService(EventBus.Service, bus)),
	);
	await runOnDatabase(outbox.publish([{ stream, event: stored }]));
	const [first] = committed;
	if (!first) throw new Error("The outbox committed nothing");
	return first.seq;
}

/** The memory store's clock, so its rows can be made to look old. */
let clock = new Date();

const stores = [
	{
		name: "memory",
		make: async () => {
			const store = inMemoryEventStore({ now: () => clock });
			const append = async (stream: EventStream, stored: DurableEvent) =>
				store.record(stream, stored).seq;
			return { store, append };
		},
		// Nothing here to reach into, so the store's clock moves on instead:
		// what is already written stays in the past, what comes next is today.
		backdate: async (_seq: number) => {
			clock = new Date();
		},
	},
	{
		name: "sqlite",
		make: async () => ({
			store: await runOnDatabase(EventStore.make),
			append: storedThroughOutbox,
		}),
		backdate: async (seq: number) => {
			await onDatabase((db) =>
				db
					.update(event)
					.set({ createdAt: new Date(Date.now() - DAY_MS) })
					.where(eq(event.seq, seq)),
			);
		},
	},
];

afterAll(closeDatabase);

for (const { name, make, backdate } of stores) {
	describe(`${name} event store`, () => {
		let store: EventStore.Interface;
		let append: (stream: EventStream, stored: DurableEvent) => Promise<number>;
		// Streams are per-test so whatever a previous test left in the
		// database cannot affect the result.
		let stream: EventStream;

		beforeEach(async () => {
			clock = new Date(Date.now() - DAY_MS);
			({ store, append } = await make());
			stream = `chat:${crypto.randomUUID()}`;
		});

		it("replays a stream in order, after a point", async () => {
			const first = await append(stream, rawEvent("message.created", { n: 1 }));
			await append(stream, rawEvent("message.created", { n: 2 }));
			await append(stream, rawEvent("message.created", { n: 3 }));

			const replayed = await store.replay(stream, first, 10);

			expect(replayed.map((row) => row.event.n)).toEqual([2, 3]);
		});

		it("returns the envelope exactly as it was stored", async () => {
			const published = rawEvent("tool_call.completed", {
				chatId: "c1",
				output: { rows: [1, 2], nested: { ok: true } },
			});

			const seq = await append(stream, published);
			const [replayed] = await store.replay(stream, seq - 1, 10);

			expect(replayed?.event).toEqual(published);
		});

		it("honours the limit", async () => {
			for (const n of [1, 2, 3]) {
				await append(stream, rawEvent("message.created", { n }));
			}

			expect(await store.replay(stream, 0, 2)).toHaveLength(2);
		});

		it("never replays another stream's events", async () => {
			await append(`workspace:${crypto.randomUUID()}`, rawEvent("chat.changed"));

			expect(await store.replay(stream, 0, 10)).toEqual([]);
		});

		it("knows whether a resume point is still here", async () => {
			const seq = await append(stream, rawEvent("message.created"));

			expect(await store.replayPage({ stream, cursor: seq }, 10)).toBeDefined();
			expect(await store.replayPage({ stream, cursor: seq + 1_000_000 }, 10)).toBeUndefined();
			// Another stream's row, after events of the stream the client is resuming.
			const elsewhere = await append(`chat:${crypto.randomUUID()}`, rawEvent("message.created"));
			expect(await store.replayPage({ stream, cursor: elsewhere }, 10)).toBeUndefined();
		});

		it("refuses an empty stream's cursor on another empty stream", async () => {
			const other: EventStream = `chat:${crypto.randomUUID()}`;
			const cursor = (await store.latest([stream, other])).get(stream);
			if (cursor === undefined) throw new Error("The stream has no cursor");

			expect(await store.replayPage({ stream: other, cursor }, 10)).toBeUndefined();
			expect(await store.replayPage({ stream, cursor }, 10)).toEqual([]);
		});

		it("starts a stream with nothing stored where every stream is, and resumes it from there", async () => {
			const elsewhere = await append(`chat:${crypto.randomUUID()}`, rawEvent("message.created"));

			const cursor = (await store.latest([stream])).get(stream);
			if (cursor === undefined) throw new Error("The stream has no cursor");
			expect(EventStore.afterCursor(cursor)).toBe(elsewhere);

			const first = await append(stream, rawEvent("message.created"));

			expect((await store.replayPage({ stream, cursor }, 10))?.map(({ seq }) => seq)).toEqual([
				first,
			]);
		});

		it("replays at most 5,000 missed events through the startup cursor", async () => {
			const changed = rawEvent("chat.changed");
			const cursor = await append(stream, changed);
			await append(`chat:${crypto.randomUUID()}`, changed);
			const first = await append(stream, changed);
			const middleEvents = 5_000 - 2;
			if (name === "sqlite") {
				await onDatabase((db) =>
					db.run(
						sql`with recursive counted(n) as (
								select 1 union all select n + 1 from counted where n < ${middleEvents}
							)
							insert into event (stream, type, payload)
							select ${stream}, ${changed.type}, ${JSON.stringify(changed)} from counted`,
					),
				);
			} else {
				for (let index = 0; index < middleEvents; index++) await append(stream, changed);
			}
			const through = await append(stream, changed);
			const overflow = await append(stream, changed);

			expect(await store.replayPage({ stream, cursor, through }, 1)).toEqual([
				{ stream, seq: first, event: changed, storedAtMillis: expect.any(Number) },
			]);
			expect(await store.replayPage({ stream, cursor, through: overflow }, 1)).toBeUndefined();
		});

		it("merges live feeds in sequence order without repeating overlapping events", async () => {
			const control: EventStream = `workspace:${crypto.randomUUID()}`;
			const cursor = await append(stream, rawEvent("message.created"));
			await append(control, rawEvent("chat.changed"));
			const first = await append(control, rawEvent("reach.changed"));
			const second = await append(stream, rawEvent("message.created"));
			await append(control, rawEvent("reach.changed"));
			const feed = { stream: control, since: cursor, types: ["reach.changed"] as const };

			const page = await store.following([{ stream, since: cursor }, feed, feed], 2);
			expect(page.map(({ seq }) => seq)).toEqual([first, second]);
		});

		it("prunes what is older than the cutoff and keeps the rest", async () => {
			const old = await append(stream, rawEvent("message.created"));
			await backdate(old);
			const kept = await append(stream, rawEvent("message.completed"));

			expect(await store.prune(new Date(Date.now() - 60_000))).toBeGreaterThanOrEqual(1);
			expect(await store.replayPage({ stream, cursor: old }, 10)).toBeUndefined();
			expect(await store.replayPage({ stream, cursor: kept }, 10)).toBeDefined();
		});

		it("prunes a large backlog oldest first, a batch at a time", async () => {
			const other: EventStream = `chat:${crypto.randomUUID()}`;
			const changed = rawEvent("chat.changed");
			const backlog = EventStore.PRUNE_BATCH_EVENTS * 2 + 500;
			// One shared timestamp, so batches split only by `seq`, older than
			// anything other tests leave behind.
			const storedAt = Date.now() - 30 * DAY_MS;
			if (name === "memory") {
				clock = new Date(storedAt);
				for (let i = 1; i <= backlog; i++) await append(i % 2 === 0 ? stream : other, changed);
				clock = new Date();
			} else
				await onDatabase((db) =>
					db.run(
						sql`with recursive counted(n) as (
							select 1 union all select n + 1 from counted where n < ${backlog}
						)
						insert into event (stream, type, payload, created_at)
						select case n % 2 when 0 then ${stream} else ${other} end,
							${changed.type}, ${JSON.stringify(changed)}, ${storedAt} from counted`,
					),
				);
			const kept = await append(stream, changed);
			const remaining = async () =>
				[...(await store.replay(stream, 0, backlog)), ...(await store.replay(other, 0, backlog))]
					.map(({ seq }) => seq)
					.sort((first, second) => first - second);
			const before = new Date(storedAt + 1);
			const all = await remaining();

			expect(await store.prune(before)).toBe(EventStore.PRUNE_BATCH_EVENTS);
			expect(await remaining()).toEqual(all.slice(EventStore.PRUNE_BATCH_EVENTS));
			for (const pruned of [stream, other]) {
				expect(await store.replayPage({ feed: { stream: pruned, since: 0 } }, 10)).toBeUndefined();
			}

			expect(await store.prune(before)).toBe(EventStore.PRUNE_BATCH_EVENTS);
			expect(await store.prune(before)).toBe(500);
			expect(await store.prune(before)).toBe(0);
			expect(await remaining()).toEqual([kept]);
			expect(await store.replayPage({ stream, cursor: kept }, 10)).toEqual([]);
		});

		it("starts a new stream past every event once all are pruned", async () => {
			const old = await append(stream, rawEvent("message.created"));
			await store.prune(new Date(Date.now() + DAY_MS));

			const fresh: EventStream = `chat:${crypto.randomUUID()}`;
			const cursor = (await store.latest([fresh])).get(fresh);
			if (cursor === undefined) throw new Error("The stream has no cursor");

			expect(EventStore.afterCursor(cursor)).toBeGreaterThanOrEqual(old);
			expect(await store.replayPage({ stream: fresh, cursor }, 10)).toEqual([]);
		});
	});
}
