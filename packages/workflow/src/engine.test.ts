import {
	Clock,
	Context,
	Duration,
	Effect,
	Exit,
	Layer,
	ManagedRuntime,
	Option,
	Schema,
} from "effect";
import { SqlClient } from "effect/sql";
import { DurableClock, DurableDeferred, Workflow, WorkflowEngine } from "effect/workflow";
import { describe, expect, it, onTestFinished } from "vitest";
import { conformance, Go, goToken, Suspending, start } from "./conformance.ts";
import { WorkflowEngines } from "./engine.ts";
import { memoryStorage, sqliteLayer } from "./sqlite-storage.test-support.ts";

describe("the memory engine", () => {
	conformance({ engine: () => WorkflowEngine.layerMemory, durable: false });
});

/** The SQLite engine over `storage`, which outlives each engine built on it, as an object's does. */
const sqliteEngine = (storage = memoryStorage(), alarm?: (deadline: Date) => void) =>
	WorkflowEngines.layer.pipe(
		Layer.provideMerge(sqliteLayer(storage)),
		Layer.provide(
			Layer.succeed(WorkflowEngines.Alarm, (deadline: Date) =>
				Effect.sync(() => alarm?.(deadline)),
			),
		),
	);

describe("the SQLite engine", () => {
	const storage = memoryStorage();
	conformance({ engine: () => sqliteEngine(storage), durable: true });

	it("drops a signal sent in a transaction that rolls back", async () => {
		const harness = start(sqliteEngine());
		const executionId = await harness.run(
			Suspending.execute({ key: crypto.randomUUID() }, { discard: true }),
		);
		await harness.untilSuspended(executionId);
		const token = goToken(executionId);

		await harness.run(
			Effect.flatMap(SqlClient.SqlClient, (sql) =>
				sql.withTransaction(
					Effect.andThen(
						DurableDeferred.succeed(Go, { token, value: "rolled back" }),
						Effect.fail("undo"),
					),
				),
			).pipe(Effect.ignore),
		);
		await harness.run(DurableDeferred.succeed(Go, { token, value: "kept" }));

		expect(await harness.result(executionId)).toBe("before:kept:after");
	});

	it("starts an execution only once the transaction that started it commits", async () => {
		const harness = start(sqliteEngine());
		const key = crypto.randomUUID();
		const executionId = await harness.run(Suspending.executionId({ key }));

		await harness.run(
			Effect.flatMap(SqlClient.SqlClient, (sql) =>
				sql.withTransaction(
					Effect.andThen(Suspending.execute({ key }, { discard: true }), Effect.fail("undo")),
				),
			).pipe(Effect.ignore),
		);
		expect(await harness.run(Suspending.poll(executionId))).toEqual(Option.none());

		await harness.run(
			Effect.flatMap(SqlClient.SqlClient, (sql) =>
				sql.withTransaction(Suspending.execute({ key }, { discard: true })),
			),
		);
		await harness.untilSuspended(executionId);
	});

	it("does not keep the dispatching request's transaction context in a detached run", async () => {
		// Transaction-local services collect work to send before the caller
		// commits. A run started after that commit must get its own batch.
		const pending = Context.Reference<string>("test/PendingEvents", {
			defaultValue: () => "fresh",
		});
		const fromRequest = Workflow.make("engine-test/from-request", {
			payload: { key: Schema.String },
			success: Schema.String,
			idempotencyKey: ({ key }) => key,
		});
		const harness = start(
			fromRequest.toLayer(() => pending).pipe(Layer.provideMerge(sqliteEngine())),
		);
		const id = await harness.run(
			Effect.flatMap(SqlClient.SqlClient, (sql) =>
				sql.withTransaction(fromRequest.execute({ key: crypto.randomUUID() }, { discard: true })),
			).pipe(Effect.provideService(pending, "request")),
		);
		const completed = await harness.run(
			Effect.flatMap(WorkflowEngines.Service, (service) =>
				Effect.andThen(service.idle, fromRequest.poll(id)),
			),
		);
		expect(Option.getOrThrow(completed)).toEqual(
			new Workflow.Complete({ exit: Exit.succeed("fresh") }),
		);
	});

	it("runs again, on recovery, an execution an eviction cut off", async () => {
		const storage = memoryStorage();
		const key = crypto.randomUUID();
		const evicted = start(sqliteEngine(storage));
		const executionId = await evicted.run(Suspending.execute({ key }, { discard: true }));
		await evicted.untilSuspended(executionId);
		await evicted.stop();
		// The signal commits in an isolate that has not yet registered the
		// workflow, so its wake cannot run it, as when the object is evicted.
		const signalling = ManagedRuntime.make(sqliteEngine(storage));
		onTestFinished(() => signalling.dispose());
		await signalling.runPromise(
			DurableDeferred.succeed(Go, { token: goToken(executionId), value: "go" }),
		);
		await signalling.dispose();

		const recovered = start(sqliteEngine(storage));
		const deadline = await recovered.run(
			Effect.flatMap(WorkflowEngines.Service, (upkeep) => upkeep.nextDeadline),
		);
		expect(Option.isSome(deadline)).toBe(true);
		await recovered.run(Effect.flatMap(WorkflowEngines.Service, (upkeep) => upkeep.recover));

		expect(await recovered.result(executionId)).toBe("before:go:after");
		await recovered.run(Effect.flatMap(WorkflowEngines.Service, (upkeep) => upkeep.idle));
		expect(
			await recovered.run(Effect.flatMap(WorkflowEngines.Service, (upkeep) => upkeep.nextDeadline)),
		).toEqual(Option.none());
	});

	it("keeps a durable clock as a deadline and fires it on recovery once due", async () => {
		const deadlines: Date[] = [];
		const harness = start(
			Layer.mergeAll(Sleeping.toLayer(sleeping)).pipe(
				Layer.provideMerge(sqliteEngine(memoryStorage(), (deadline) => deadlines.push(deadline))),
			),
		);
		const startedAt = Date.now();
		const executionId = await harness.run(Sleeping.execute({ key: "a" }, { discard: true }));
		await harness.until(() =>
			deadlines.some((deadline) => deadline.getTime() > startedAt + 60_000),
		);
		const upkeep = WorkflowEngines.Service;
		await harness.run(Effect.flatMap(upkeep, (service) => service.idle));

		const next = await harness.run(Effect.flatMap(upkeep, (service) => service.nextDeadline));
		const at = Option.getOrThrow(next).getTime();
		expect(at).toBeGreaterThanOrEqual(startedAt + Duration.toMillis(SLEEP));

		// Not yet due: recovering leaves it asleep.
		await harness.run(Effect.flatMap(upkeep, (service) => service.recover));
		expect(Option.getOrThrow(await harness.run(Sleeping.poll(executionId)))._tag).toBe("Suspended");

		await harness.run(
			Effect.flatMap(upkeep, (service) => service.recover).pipe(
				Effect.updateService(Clock.Clock, (clock) => clockAt(clock, at)),
			),
		);
		const done = await harness.run(
			Effect.flatMap(upkeep, (service) => Effect.andThen(service.idle, Sleeping.poll(executionId))),
		);
		expect(Option.getOrThrow(done)).toEqual(new Workflow.Complete({ exit: Exit.succeed("woke") }));
	});
});

const SLEEP = Duration.minutes(5);

const Sleeping = Workflow.make("engine-test/sleeping", {
	payload: { key: Schema.String },
	success: Schema.String,
	idempotencyKey: (payload) => payload.key,
});

const sleeping = () => Effect.as(DurableClock.sleep({ name: "nap", duration: SLEEP }), "woke");

/** `clock`, but reading wall-clock time as `millis`: an alarm firing at a deadline. */
const clockAt = (clock: Clock.Clock, millis: number): Clock.Clock => ({
	currentTimeMillisUnsafe: () => millis,
	currentTimeMillis: Effect.succeed(millis),
	currentTimeNanosUnsafe: () => BigInt(millis) * 1_000_000n,
	currentTimeNanos: Effect.succeed(BigInt(millis) * 1_000_000n),
	monotonicTimeNanosUnsafe: () => clock.monotonicTimeNanosUnsafe(),
	monotonicTimeNanos: clock.monotonicTimeNanos,
	sleep: (duration) => clock.sleep(duration),
});
