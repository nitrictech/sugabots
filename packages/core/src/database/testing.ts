import { setTimeout as delay } from "node:timers/promises";
import { Context, Effect, Layer, ManagedRuntime } from "effect";
import { onTestFinished } from "vitest";
import { BlobStore } from "../blob-store/blob-store.ts";
import { testRendererLayer } from "../files/exports/drawing.test-support.ts";
import { Ids } from "../ids/ids.ts";
import { Secrets } from "../secrets/secrets.ts";
import { ServerSettings } from "../server-settings/server-settings.ts";
import {
	Database,
	type Executor,
	effectRunner,
	type QueryFailure,
	query,
	type RunEffect,
	Transaction,
	transaction,
	transactional,
} from "./database.ts";

import { testDatabaseLayer } from "./sqlite.test-support.ts";

/** All service runtimes in this test file share the same SQLite client, just
 * as all requests to a Durable Object share its one storage gate.
 */
const sqlite = ManagedRuntime.make(
	Layer.mergeAll(testDatabaseLayer, BlobStore.testLayer, testRendererLayer),
);
let outstanding = 0;
function observed<A, E, R>(work: Effect.Effect<A, E, R>) {
	return Effect.flatMap(Effect.serviceOption(Transaction), (open) => {
		if (open._tag === "Some") return work;
		outstanding++;
		return Effect.ensuring(
			work,
			Effect.sync(() => {
				outstanding--;
			}),
		);
	});
}
export const databaseLayerForTests = Layer.effectContext(
	Effect.promise(() => sqlite.context()),
).pipe(
	Layer.flatMap((context) => {
		const database = Context.get(context, Database);
		return Layer.succeedContext(
			Context.add(
				context,
				Database,
				Database.of({
					execute: (run) => observed(database.execute(run)),
					transaction: (work) => observed(database.transaction(work)),
				}),
			),
		);
	}),
);

export const testInfrastructure = Layer.mergeAll(
	Layer.succeed(Secrets.Service, Secrets.fromKey(Buffer.alloc(32).toString("base64"))),
	Layer.succeed(
		ServerSettings.Service,
		ServerSettings.fromUrls({ isProduction: false, publicUrl: "http://sugabots.test" }),
	),
).pipe(Layer.provideMerge(Ids.layer), Layer.provideMerge(databaseLayerForTests));

export type TestInfrastructure = Layer.Success<typeof testInfrastructure>;

export const databaseForTests = ManagedRuntime.make(testInfrastructure);

/** Call from the file's afterAll. */
export const closeDatabase = async (): Promise<void> => {
	await databaseForTests.dispose();
	await sqlite.dispose();
};

/** Runs one Effect against the test database. */
export const runOnDatabase = effectRunner<TestInfrastructure>(databaseForTests);

/** One fixture or assertion is a unit, including linked inserts that must
 * both exist when the transaction checks its deferred foreign keys. */
export const onDatabase = <A>(run: (db: Executor) => Effect.Effect<A, QueryFailure>): Promise<A> =>
	runOnDatabase(transaction(query(run)));

/** The first operation owns the single connection and the others are queued. */
export async function waitUntilWaitingOnLocks(count: number, signal?: AbortSignal): Promise<void> {
	const deadline = AbortSignal.timeout(4000);
	const stop = signal ? AbortSignal.any([signal, deadline]) : deadline;
	while (outstanding < count + 1) await delay(1, undefined, { signal: stop });
}

/**
 * Runs `work` in a transaction and holds it open, with the locks `work` took,
 * until `release` is called, so a case can start another write against them.
 * `afterRelease` runs in the same transaction once released, before it commits.
 *
 * `held` resolves with `work`'s value once `work` is done, or rejects if the
 * transaction fails first. `release` lets the transaction finish and resolves
 * once it has committed. Call it to choose when the transaction commits; a case
 * that ends without calling it, by failing or timing out, has the transaction
 * released when it finishes, so its locks never stall the cases after it.
 *
 * Call it from inside a case, not from a `beforeAll` or `beforeEach`.
 */
export function holdTransaction<A>(
	work: Effect.Effect<A, unknown, TestInfrastructure | Transaction>,
	afterRelease: Effect.Effect<unknown, unknown, TestInfrastructure | Transaction> = Effect.void,
): {
	held: Promise<A>;
	release: () => Promise<void>;
	waitForWaiters: (count: number, signal?: AbortSignal) => Promise<void>;
} {
	const released = Promise.withResolvers<void>();
	const acquired = Promise.withResolvers<A>();
	const held = acquired.promise;
	const holding = transaction(
		Effect.gen(function* () {
			acquired.resolve(yield* work);
			yield* Effect.promise(() => released.promise);
			yield* afterRelease;
		}),
	);
	const finished = runOnDatabase(holding).then(() => {});
	void finished.catch(acquired.reject);
	const release = () => {
		released.resolve();
		return finished;
	};
	// A failure has already reached the case through `held` or `release`.
	onTestFinished(() => release().catch(() => {}));
	return {
		held,
		release,
		waitForWaiters: waitUntilWaitingOnLocks,
	};
}

/** The same service with its methods returning promises. */
export type Promised<Service> = {
	[Method in keyof Service]: Service[Method] extends (
		...args: infer Args
	) => Effect.Effect<infer Value, infer _Failure, infer _Context>
		? (...args: Args) => Promise<Value>
		: never;
};

/**
 * `service` with its methods returning promises, each run by `run`. A method
 * needing a service `run` does not provide is a type error.
 */
export function promising<R>(run: RunEffect<R>) {
	return <
		Service extends Record<keyof Service, (...args: never[]) => Effect.Effect<unknown, unknown, R>>,
	>(
		service: Service,
	): Promised<Service> => {
		const promises: Record<string, unknown> = {};
		for (const [name, method] of Object.entries(service)) {
			const call = method as (...args: unknown[]) => Effect.Effect<unknown, unknown, R>;
			promises[name] = (...args: unknown[]) => run(call.call(service, ...args));
		}
		return promises as Promised<Service>;
	};
}

export const databasePromises = promising(runOnDatabase);

/**
 * `service`, built by `layer` over the test infrastructure, with its methods
 * returning promises.
 */
export async function servedOnDatabase<
	Identifier,
	Shape extends Record<keyof Shape, (...args: never[]) => Effect.Effect<unknown, unknown>>,
>(
	service: Context.Key<Identifier, Shape>,
	layer: Layer.Layer<Identifier, never, TestInfrastructure>,
): Promise<Promised<Shape>> {
	return databasePromises(await runOnDatabase(Effect.provide(service, layer)));
}

/**
 * A database nothing is expected to reach.
 *
 * For the cases that are about routing, or about a fake service, and never send
 * a query. Reaching it is a bug in the test rather than a thing to tolerate, so
 * the executor dies and names itself.
 */
export const noDatabase: Layer.Layer<Database> = Layer.succeed(Database, {
	execute: () => Effect.die(new Error("This test has no database")),
	transaction: transactional((use) => use),
});
