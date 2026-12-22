export * as EventPruning from "./prune.ts";

import { DateTime, Duration, Effect } from "effect";
import { EventStore } from "./store.ts";

/** A stream cursor older than this may have to reset to a fresh snapshot. */
export const retention = Duration.days(7);

/** One prune of the expired backlog, and whether another sweep should follow soon. */
export interface Swept {
	readonly removed: number;
	/** The sweep removed a full batch, so more events may already have expired. */
	readonly more: boolean;
}

export const sweep: Effect.Effect<Swept, never, EventStore.Service> = Effect.gen(function* () {
	const store = yield* EventStore.Service;
	const cutoff = DateTime.subtractDuration(yield* DateTime.now, retention);
	const removed = yield* Effect.promise(() => store.prune(DateTime.toDate(cutoff)));
	return { removed, more: removed >= EventStore.PRUNE_BATCH_EVENTS };
}).pipe(Effect.withSpan("Event prune"));
