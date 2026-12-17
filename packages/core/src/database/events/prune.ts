export * as EventPruning from "./prune.ts";

import { DateTime, Duration, Effect } from "effect";
import { EventStore } from "./store.ts";

/** A stream cursor older than this may have to reset to a fresh snapshot. */
export const retention = Duration.days(7);

export const sweep = Effect.gen(function* () {
	const store = yield* EventStore.Service;
	const cutoff = DateTime.subtractDuration(yield* DateTime.now, retention);
	return yield* Effect.promise(() => store.prune(DateTime.toDate(cutoff)));
}).pipe(Effect.withSpan("Event prune"));
