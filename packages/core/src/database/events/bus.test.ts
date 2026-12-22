import {
	type DurableEventType,
	EVENT_VERSION,
	type EventStream,
	type EventType,
	type StreamEvent,
} from "@sugabots/contracts";
import { describe, expect, it } from "vitest";
import { EventBus } from "./bus.ts";
import { inMemoryEventStore } from "./testing.ts";

/**
 * The bus, without an HTTP layer. `events.test.ts` beside the routes proves the
 * same behaviour over a real stream; these are the cases that are awkward to
 * provoke through a socket.
 */

const STREAM = "chat:c1";

function rawEvent<const T extends EventType>(
	type: T,
	data: Record<string, unknown> = {},
): StreamEvent & { type: T } {
	return { ...data, v: EVENT_VERSION, type };
}

/**
 * Reads `count` events off a subscription, then lets go of it. Called without
 * `await` so the subscriber is registered before the test publishes: the
 * generator turns as far as its first suspension the moment `next` is called,
 * and registration happens before that.
 */
function take(
	stream: AsyncIterable<EventBus.Delivery>,
	count: number,
	timeoutMs = 1000,
): Promise<EventBus.Delivery[]> {
	const iterator = stream[Symbol.asyncIterator]();
	const taken: EventBus.Delivery[] = [];

	let deadline: ReturnType<typeof setTimeout> | undefined;
	const expired = new Promise<never>((_, reject) => {
		deadline = setTimeout(
			() => reject(new Error(`only ${taken.length} of ${count} events arrived`)),
			timeoutMs,
		);
	});

	return (async () => {
		try {
			while (taken.length < count) {
				const next = await Promise.race([iterator.next(), expired]);
				if (next.done) {
					break;
				}
				taken.push(next.value);
			}
			return taken;
		} finally {
			clearTimeout(deadline);
			await iterator.return?.(undefined);
		}
	})();
}

/** A bus over a memory store, and `commit`, which stores an event and delivers it as the outbox does. */
function bus() {
	const store = inMemoryEventStore();
	const events = EventBus.inProcess();
	const commit = (stream: EventStream, event: StreamEvent & { type: DurableEventType }) =>
		events.publishCommitted([store.record(stream, event)]);
	return { events, store, commit };
}

describe("publish and subscribe", () => {
	it("fans out an already committed event without storing it twice", async () => {
		const { events, store, commit } = bus();
		const live = take(events.subscribe(STREAM), 1);
		const event = rawEvent("chat.changed", { chatId: "c1" });

		await commit(STREAM, event);

		expect(await live).toEqual([{ seq: 1, event }]);
		expect(await store.replay(STREAM, 0, 10)).toEqual([{ seq: 1, event }]);
	});

	it("delivers to every live subscriber", async () => {
		const { events } = bus();
		const first = take(events.subscribe(STREAM), 1);
		const second = take(events.subscribe(STREAM), 1);

		await events.publish(STREAM, rawEvent("message.delta", { id: "m1" }));

		expect((await first)[0]?.event.id).toBe("m1");
		expect((await second)[0]?.event.id).toBe("m1");
	});

	it("keeps streams apart", async () => {
		const { events } = bus();
		const chat = take(events.subscribe(STREAM), 1);

		await events.publish("workspace:w1", rawEvent("message.delta", { id: "elsewhere" }));
		await events.publish(STREAM, rawEvent("message.delta", { id: "here" }));

		expect((await chat).map((delivery) => delivery.event.id)).toEqual(["here"]);
	});

	it("numbers committed events and leaves live-only ones unnumbered", async () => {
		const { events, commit } = bus();
		const stream = take(events.subscribe(STREAM), 2);

		await events.publish(STREAM, rawEvent("message.delta", { text: "hi" }));
		await commit(STREAM, rawEvent("message.completed"));

		const [delta, completed] = await stream;
		expect(delta?.seq).toBeUndefined();
		expect(completed?.seq).toBe(1);
	});

	it("holds ordering within a stream when publishes overlap", async () => {
		const { events } = bus();
		const stream = take(events.subscribe(STREAM), 5);

		await Promise.all(
			[1, 2, 3, 4, 5].map((n) => events.publish(STREAM, rawEvent("message.delta", { n }))),
		);

		expect((await stream).map((delivery) => delivery.event.n)).toEqual([1, 2, 3, 4, 5]);
	});

	it("stops when the caller aborts", async () => {
		const { events } = bus();
		const abort = new AbortController();
		const stream = events.subscribe(STREAM, { signal: abort.signal });

		const drained = (async () => {
			const seen: EventBus.Delivery[] = [];
			for await (const delivery of stream) {
				seen.push(delivery);
				abort.abort();
			}
			return seen;
		})();

		await events.publish(STREAM, rawEvent("message.delta"));

		expect(await drained).toHaveLength(1);
	});
});

describe("slow subscribers", () => {
	it("are dropped with a reset rather than buffered forever", async () => {
		const events = EventBus.inProcess({ maxBuffered: 3 });
		const iterator = events.subscribe(STREAM)[Symbol.asyncIterator]();

		// One read, so the subscriber exists and is registered. It then sits on
		// the yield without asking for another, which is a consumer that has
		// stopped keeping up.
		const first = iterator.next();
		await events.publish(STREAM, rawEvent("message.delta", { n: 0 }));
		expect((await first).value?.event.n).toBe(0);

		for (const n of [1, 2, 3, 4]) {
			await events.publish(STREAM, rawEvent("message.delta", { n }));
		}

		expect((await iterator.next()).value?.event.type).toBe("reset");
		// Reset here means "reconnect": the stream ends rather than carrying on
		// with a history the client can no longer trust.
		expect((await iterator.next()).done).toBe(true);
	});
});

describe("closing the bus", () => {
	it("ends the subscriptions parked on it, so the process can stop", async () => {
		// Behind a parked subscriber is an open response holding a socket. Left
		// parked, they keep the server from closing and the process from exiting,
		// which is a restart that never finishes.
		const { events } = bus();
		const stream = events.subscribe(STREAM)[Symbol.asyncIterator]();
		// Parks it: nothing has been published, so it is waiting for the first event.
		const parked = stream.next();

		await events.close();

		expect(await parked).toEqual({ done: true, value: undefined });
	});
});
