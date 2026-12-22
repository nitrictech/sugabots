import {
	type Database,
	type Executor,
	effectRunner,
	type QueryFailure,
	query,
} from "@sugabots/core/database/database";
import type { Effect, ManagedRuntime } from "effect";

/**
 * Stands in for `@sugabots/core/database/testing` in the worker bundle, so
 * core's seed helpers write through the server object's own runtime and its
 * Durable Object SQLite rather than Node's.
 */
let runtime: ManagedRuntime.ManagedRuntime<Database, never> | undefined;

export function seedThrough(served: ManagedRuntime.ManagedRuntime<Database, never>) {
	runtime = served;
}

export const runOnDatabase = <A, E>(effect: Effect.Effect<A, E, Database>): Promise<A> => {
	if (!runtime) throw new Error("The server object has not started");
	return effectRunner(runtime)(effect);
};

export const onDatabase = <A>(run: (db: Executor) => Effect.Effect<A, QueryFailure>): Promise<A> =>
	runOnDatabase(query(run));
