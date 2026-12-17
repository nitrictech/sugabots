import { Duration, Effect } from "effect";
import { TestClock } from "effect/testing";
import { expect, it } from "vitest";
import { EventPruning } from "./prune.ts";
import { EventStore } from "./store.ts";
import { inMemoryEventStore } from "./testing.ts";

it("prunes one week behind each explicit wake and retries a failed wake", async () => {
	const cutoffs: Date[] = [];
	const store: EventStore.Interface = {
		...inMemoryEventStore(),
		async prune(before) {
			cutoffs.push(before);
			if(cutoffs.length === 1) throw new Error("storage unavailable");
			return 3;
		},
	};
	const removed = await Effect.runPromise(Effect.gen(function*(){
		yield* TestClock.adjust(Duration.days(10));
		yield* Effect.exit(EventPruning.sweep);
		yield* TestClock.adjust(Duration.days(1));
		expect(cutoffs).toHaveLength(1);
		return yield* EventPruning.sweep;
	}).pipe(Effect.provideService(EventStore.Service,store),Effect.provide(TestClock.layer())));
	expect(removed).toBe(3);
	expect(cutoffs).toEqual([3,4].map((days)=>new Date(Duration.toMillis(Duration.days(days)))));
});
