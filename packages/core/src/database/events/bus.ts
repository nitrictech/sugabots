export * as EventBus from "./bus.ts";

import {
	type EphemeralEventType,
	type EventStream,
	resetEvent,
	type StreamEvent,
} from "@sugabots/contracts";
import { Context, Effect, Layer } from "effect";
import { processLayer, Tier } from "../../tiers.ts";
import type { CommittedEvent } from "./outbox.ts";

/**
 * Publish and fan-out for live updates, in order within each stream.
 *
 * One object holds the database and runs every workflow that changes it, so
 * the bus needs no relay: what commits here is heard here.
 */

export interface Interface {
	/** Sends an event that is never stored to the stream's live subscribers. */
	publish(stream: EventStream, event: StreamEvent & { type: EphemeralEventType }): Promise<void>;
	/** Sends events `EventOutbox` stored, once their transaction committed. */
	publishCommitted(events: CommittedEvent[]): Promise<void>;
	subscribe(stream: EventStream, options?: SubscribeOptions): AsyncIterable<Delivery>;
	/**
	 * Ends every subscription.
	 *
	 * Ending them is what lets the process stop. A subscriber parks forever
	 * waiting for the next event, and behind each one is an open response
	 * holding a socket, so a server that closes without this waits on clients
	 * that are never going to hang up. Closing twice is the same as once.
	 */
	close(): Promise<void>;
}

export class Service extends Context.Service<Service, Interface>()("@sugabots/core/EventBus") {
	declare readonly [Tier]: "process";
}

/** A hibernating subscriber resumes from the log on a committed event.
 * A transient event has no replay, so wait until it is listening again. */
export type Resume = (stream: EventStream, event: StreamEvent) => Promise<void> | undefined;

export const ResumeSubscribers = Context.Reference<Resume | undefined>(
	"@sugabots/core/EventBus/ResumeSubscribers",
	{ defaultValue: () => undefined },
);

/** The process's bus, closed when the layer's scope is. */
export const make = Effect.acquireRelease(
	Effect.map(ResumeSubscribers, (resume) => inProcess({ resume })),
	(bus) => Effect.promise(() => bus.close()),
);

export const layer = processLayer(Layer.effect(Service, make));

/** An event as a subscriber receives it. Only durable events carry a `seq`. */
export interface Delivery {
	seq?: number;
	event: StreamEvent;
}

interface SubscribeOptions {
	/** Ends the subscription. The stream route aborts on disconnect and on age. */
	signal?: AbortSignal;
}

/** How many events a subscriber may fall behind before it is dropped. */
const MAX_BUFFERED = 1000;

interface Subscriber {
	queue: Delivery[];
	/** Set while the subscriber is parked waiting for the next event. */
	wake?: () => void;
	/** True once the queue overflowed: the subscriber gets a `reset` and ends. */
	overflowed: boolean;
}

interface InProcessOptions {
	maxBuffered?: number;
	resume?: Resume;
}

/**
 * The bus in this process. Each publish hands its events to every subscriber
 * before it returns, so subscribers receive a stream's events in the order
 * they were published.
 */
export function inProcess({
	maxBuffered = MAX_BUFFERED,
	resume,
}: InProcessOptions = {}): Interface {
	const streams = new Map<EventStream, Set<Subscriber>>();
	let closed = false;

	function deliver(stream: EventStream, delivery: Delivery): void {
		for (const subscriber of streams.get(stream) ?? []) {
			if (subscriber.overflowed) {
				continue;
			}
			if (subscriber.queue.length >= maxBuffered) {
				// A consumer this far behind will not catch up by being sent
				// more. Drop what it has not read; it reconnects and resumes.
				subscriber.overflowed = true;
				subscriber.queue.length = 0;
			} else {
				subscriber.queue.push(delivery);
			}
			subscriber.wake?.();
		}
	}

	return {
		async publish(stream, event) {
			const opening = resume?.(stream, event);
			if (opening) await opening;
			deliver(stream, { event });
		},

		async publishCommitted(events) {
			for (const { stream, seq, event } of events) {
				deliver(stream, { seq, event });
				// A new listener reads through this seq on startup. Do not
				// block live delivery or the outbox on another session's proof.
				void resume?.(stream, event);
			}
		},

		async close() {
			closed = true;
			for (const subscribers of streams.values()) {
				for (const subscriber of subscribers) {
					subscriber.wake?.();
				}
			}
		},

		async *subscribe(stream, { signal } = {}) {
			const subscriber: Subscriber = { queue: [], overflowed: false };
			const subscribers = streams.get(stream) ?? new Set<Subscriber>();
			subscribers.add(subscriber);
			streams.set(stream, subscribers);

			try {
				while (!signal?.aborted && !closed) {
					if (subscriber.overflowed) {
						yield { event: resetEvent() };
						return;
					}

					const delivery = subscriber.queue.shift();
					if (!delivery) {
						await parked(subscriber, signal);
						continue;
					}
					yield delivery;
				}
			} finally {
				subscribers.delete(subscriber);
				if (subscribers.size === 0) {
					streams.delete(stream);
				}
			}
		},
	};
}

/** Waits for the next event on this subscriber, or for the stream to end. */
function parked(subscriber: Subscriber, signal: AbortSignal | undefined): Promise<void> {
	return new Promise<void>((resolve) => {
		const done = () => {
			subscriber.wake = undefined;
			signal?.removeEventListener("abort", done);
			resolve();
		};

		subscriber.wake = done;
		signal?.addEventListener("abort", done, { once: true });
	});
}
