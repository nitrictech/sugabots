export * as WorkflowEngines from "./engine.ts";

import {
	Cause,
	Clock,
	Context,
	Deferred,
	Duration,
	Effect,
	Exit,
	Fiber,
	Layer,
	Option,
	Schema,
	Scope,
} from "effect";
import { SqlClient } from "effect/sql";
import { type Activity, type DurableClock, Workflow, WorkflowEngine } from "effect/workflow";

/**
 * Effect's `WorkflowEngine`, durable in the SQLite database behind the
 * `SqlClient` it is given: the Durable Object's own storage, which the app's
 * domain writes use too. Workflow code depends only on Effect's workflow API;
 * unit tests may run it on `WorkflowEngine.layerMemory` instead.
 *
 * Every durable step goes through that `SqlClient`: starting an execution,
 * completing a deferred, interrupting, resuming and scheduling a clock. Made
 * inside the caller's transaction, each commits or rolls back with it, and the
 * in-memory wake that follows runs only once it has committed. Should that
 * wake be lost, as when the isolate is evicted, the committed rows say what
 * still has to run, and `recover` runs it.
 *
 * Runs live as fibers in the scope of the workflow layers that registered
 * them, in this isolate only. There is no lock and no polling: one Durable
 * Object owns its database, and its host calls `recover` when it starts and
 * whenever the deadline `nextDeadline` gives comes due, from an alarm.
 */
export interface Interface {
	/**
	 * Starts every execution with work to do that is not already running in
	 * this isolate: runs cut off by a crash or eviction, executions woken by a
	 * committed signal whose wake was lost, and durable clocks that are due.
	 * Returns once those runs have started, not once they finish. Safe to repeat.
	 */
	readonly recover: Effect.Effect<void>;
	/**
	 * When the host must next call `recover`: the earliest durable clock, or,
	 * while any execution is running, a guard soon enough to restart runs an
	 * eviction cut off. None when nothing is pending.
	 */
	readonly nextDeadline: Effect.Effect<Option.Option<Date>>;
	/** Waits until no run is live. False if the engine was already idle. */
	readonly idle: Effect.Effect<boolean>;
	/**
	 * Which of `executionIds` have ended, completed or died, as recorded in the
	 * database. An ended execution never runs again.
	 */
	readonly ended: (executionIds: ReadonlyArray<string>) => Effect.Effect<ReadonlySet<string>>;
}

export class Service extends Context.Service<Service, Interface>()(
	"@sugabots/workflow/WorkflowEngines",
) {}

/**
 * How the engine asks its host to call `recover` at a time: when it schedules
 * a clock and when it starts a run, after the write that made the deadline has
 * committed. A Durable Object sets its alarm here, unless an earlier one is
 * already set. Without one, the host relies on calling `recover` itself.
 */
export const Alarm = Context.Reference<(deadline: Date) => Effect.Effect<void>>(
	"@sugabots/workflow/WorkflowEngines/Alarm",
	{ defaultValue: () => () => Effect.void },
);

/**
 * How long a run may go without its host calling `recover`. While an execution
 * runs, the engine keeps a deadline this far ahead, so that the host's alarm
 * restarts a run whose isolate was evicted, and keeps the object busy meanwhile.
 */
export const RUNNING_GUARD = Duration.seconds(30);

export const make = Effect.gen(function* () {
	const sql = yield* SqlClient.SqlClient;
	const alarm = yield* Alarm;
	const engineScope = yield* Effect.scope;
	// Runs start from callbacks in a caller's context: an HTTP request's span,
	// or a transaction that has ended. They run in the engine's own instead.
	const engineContext = yield* Effect.context<never>();
	yield* createTables(sql).pipe(Effect.orDie);

	const registrations = new Map<string, Registration>();
	const live = new Map<string, LiveExecution>();
	const completions = new Map<string, Deferred.Deferred<void>>();
	const deferredState = WorkflowEngine.makeDeferredState();
	let idleSignal: Deferred.Deferred<void> | undefined;

	const store = makeStore(sql);

	const requestAlarm = (deadline: Date) =>
		alarm(deadline).pipe(
			Effect.catchCause((cause) => Effect.logError("Requesting a workflow alarm failed", cause)),
		);

	const guardDeadline = Effect.map(
		Clock.currentTimeMillis,
		(now) => new Date(now + Duration.toMillis(RUNNING_GUARD)),
	);

	const completionOf = (executionId: string) => {
		let completion = completions.get(executionId);
		if (!completion) {
			completion = Deferred.makeUnsafe<void>();
			completions.set(executionId, completion);
		}
		return completion;
	};

	const announceCompletion = (executionId: string) =>
		Effect.suspend(() => {
			const completion = completions.get(executionId);
			completions.delete(executionId);
			return completion ? Deferred.succeed(completion, undefined) : Effect.void;
		});

	/**
	 * Runs the execution in this isolate until it settles: replays it while it
	 * is marked running, and stops once it has completed, suspended with no
	 * wake pending, or been cut off without a result. A wake that arrives while
	 * it runs is noted in `pending` or in the row's wake count, so none is lost.
	 */
	const drive = (executionId: string, execution: LiveExecution): Effect.Effect<void> =>
		Effect.gen(function* () {
			while (true) {
				execution.pending = false;
				const row = yield* store.execution(executionId);
				if (row?.state !== "running") {
					if (yield* stopUnlessWoken(executionId, execution)) return;
					continue;
				}
				const registration = registrations.get(row.workflow);
				if (!registration) {
					yield* Effect.logWarning(
						"A workflow execution has no registered workflow; left to run later",
						{
							executionId,
							workflow: row.workflow,
						},
					);
					return;
				}
				execution.interrupt = Math.max(execution.interrupt, row.interrupt) as InterruptLevel;
				// A run that cannot start, such as one whose payload no longer
				// decodes, dies rather than being retried on every alarm.
				const exit = yield* runOnce(registration, row, execution).pipe(
					Effect.catchCause((cause) => Effect.succeed(Exit.failCause(cause))),
				);
				const outcome = yield* settle(registration.workflow, row, exit);
				if (
					outcome === "cut off" &&
					execution.interrupt !== INTERRUPT_UNSAFE &&
					(yield* stopUnlessWoken(executionId, execution))
				) {
					return;
				}
			}
		}).pipe(
			Effect.ensuring(Effect.sync(() => leave(executionId, execution))),
			Effect.catchCause((cause) =>
				Cause.hasInterruptsOnly(cause)
					? Effect.void
					: Effect.logError("Driving a workflow execution failed; left to recover", cause, {
							executionId,
						}),
			),
		);

	/** Stops tracking the execution as live here, signalling `idle` once none is. */
	const leave = (executionId: string, execution: LiveExecution): void => {
		if (live.get(executionId) === execution) live.delete(executionId);
		if (live.size > 0 || !idleSignal) return;
		Deferred.doneUnsafe(idleSignal, Exit.void);
		idleSignal = undefined;
	};

	/**
	 * Whether the driver may stop: no wake has arrived since it last looked.
	 * The check and leaving `live` are one synchronous step, so a later wake
	 * starts a new driver instead of setting a flag no driver reads.
	 */
	const stopUnlessWoken = (executionId: string, execution: LiveExecution): Effect.Effect<boolean> =>
		Effect.sync(() => {
			if (execution.pending) return false;
			leave(executionId, execution);
			return true;
		});

	/** Starts driving the execution here unless it already is; returns at once. */
	const wake = (executionId: string): Effect.Effect<void> =>
		Effect.suspend(() => {
			const running = live.get(executionId);
			if (running) {
				running.pending = true;
				return Effect.void;
			}
			if (engineScope.state._tag === "Closed") return Effect.void;
			const execution: LiveExecution = {
				pending: false,
				interrupt: INTERRUPT_NONE,
				instance: undefined,
				fiber: undefined,
				scope: Scope.makeUnsafe(),
				settled: Deferred.makeUnsafe(),
			};
			live.set(executionId, execution);
			return Effect.gen(function* () {
				yield* drive(executionId, execution).pipe(
					Effect.ensuring(Deferred.succeed(execution.settled, undefined)),
					// provideContext merges the caller's services. A stale transaction
					// would collect a run's events in a batch that has already flushed.
					Effect.updateContext((_: Context.Context<never>) => engineContext),
					Effect.forkIn(engineScope),
				);
				yield* Effect.flatMap(guardDeadline, requestAlarm);
			});
		});

	/** Runs `wake` once the enclosing transaction commits, or now outside one. */
	const wakeAfterCommit = (executionId: string) => sql.afterCommit(wake(executionId));

	const runOnce = (registration: Registration, row: ExecutionRow, execution: LiveExecution) =>
		Effect.gen(function* () {
			const payload = yield* decodePayload(registration.workflow, row.payload);
			// A run that ended without suspending closed the execution's scope.
			if (execution.scope.state._tag === "Closed") execution.scope = Scope.makeUnsafe();
			const executionScope = execution.scope;
			// A superseded instance retained by a finalizer no longer needs its wait set.
			execution.instance?.awaitedDeferreds.clear();
			const instance = WorkflowEngine.WorkflowInstance.initial(
				registration.workflow,
				row.executionId,
				{ scope: reuseOrForkScope(execution.instance?.scope, executionScope) },
			);
			execution.instance = instance;
			const fiber = yield* registration.execute(payload, row.executionId).pipe(
				Effect.onExit((exit) => {
					// Safe interrupts take effect only when the run would suspend;
					// unsafe interrupts must also survive a replay that completes normally.
					if (
						execution.interrupt === INTERRUPT_NONE ||
						(execution.interrupt !== INTERRUPT_UNSAFE &&
							!instance.suspended &&
							!instance.abandoned &&
							!(
								Context.get(instance.workflow.annotations, Workflow.SuspendOnFailure) &&
								Exit.isFailure(exit)
							))
					) {
						return Effect.void;
					}
					instance.interrupted = true;
					instance.suspended = false;
					return Effect.withFiber((fiber) => Effect.interruptible(Fiber.interrupt(fiber)));
				}),
				// Deferred wakes interrupt only the body, so `intoResult` still reports `Suspended`.
				(effect) => deferredState.trackRun(instance, effect),
				Workflow.intoResult,
				Effect.provideService(RetryingExecution, undefined),
				Effect.provideService(WorkflowEngine.WorkflowInstance, instance),
				Effect.provideService(WorkflowEngine.WorkflowEngine, engine),
				Effect.onExit((exit) =>
					Exit.isSuccess(exit) && exit.value._tag === "Suspended"
						? Effect.void
						: // The final run's scope closes with the real exit, so closing the
							// execution's scope then skips superseded runs' compensations.
							Scope.close(executionScope, Exit.void),
				),
				Effect.forkIn(registration.scope, { startImmediately: true }),
			);
			execution.fiber = fiber;
			return yield* Fiber.await(fiber);
		});

	/**
	 * Records how a run ended. A completed run stores its result and wakes the
	 * executions waiting on it. A suspended one is marked so only if nothing
	 * woke it while it ran; otherwise it stays running, to replay. One cut off
	 * by an interruption from outside records nothing, and runs again later.
	 */
	const settle = (
		workflow: Workflow.Any,
		row: ExecutionRow,
		exit: Exit.Exit<Workflow.Result<unknown, unknown>>,
	) =>
		Effect.gen(function* () {
			if (Exit.isSuccess(exit) && exit.value._tag === "Suspended") {
				const result = yield* encodeResult(workflow, exit.value);
				yield* store.suspend(row, exit.value.failed === true ? "failed" : "suspended", result);
				return "suspended" as const;
			}
			if (Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)) return "cut off" as const;
			const ending = Exit.isSuccess(exit)
				? { state: "complete" as const, result: yield* encodeResult(workflow, exit.value) }
				: { state: "died" as const, result: encodeCause(exit.cause) };
			const parents = yield* store.finish(row.executionId, ending.state, ending.result);
			yield* announceCompletion(row.executionId);
			yield* Effect.forEach(parents, wake, { discard: true });
			return "complete" as const;
		});

	const engine = WorkflowEngine.makeUnsafe({
		register: (workflow, execute) =>
			Effect.map(Effect.scope, (scope) => {
				registrations.set(workflow._tag, { workflow, execute, scope });
			}),

		execute: <const Discard extends boolean>(
			workflow: Workflow.Any,
			options: {
				readonly executionId: string;
				readonly payload: object;
				readonly discard: Discard;
				readonly parent?: WorkflowEngine.WorkflowInstance["Service"] | undefined;
				readonly detached?: boolean | undefined;
			},
		) =>
			Effect.gen(function* () {
				if (!registrations.has(workflow._tag)) {
					return yield* Effect.die(new Error(`Workflow ${workflow._tag} is not registered`));
				}
				const payload = yield* encodePayload(workflow, options.payload);
				const parent = options.detached ? undefined : options.parent?.executionId;
				yield* store.start({
					executionId: options.executionId,
					workflow: workflow._tag,
					payload,
					parent,
				});
				yield* wakeAfterCommit(options.executionId);
				if (options.discard) return undefined as never;
				const running = live.get(options.executionId);
				if (running) yield* Deferred.await(running.settled);
				const result = yield* readResult(workflow, options.executionId);
				return Option.getOrElse(result, () => new Workflow.Suspended({})) as never;
			}).pipe(Effect.orDie),

		poll: (workflow, executionId) => readResult(workflow, executionId).pipe(Effect.orDie),

		awaitComplete: (_workflow, executionId) => Deferred.await(completionOf(executionId)),

		interrupt: (_workflow, executionId) =>
			Effect.gen(function* () {
				if (!(yield* store.interrupt(executionId, INTERRUPT_SAFE))) return;
				yield* sql.afterCommit(
					Effect.suspend(() => {
						const running = live.get(executionId);
						if (running)
							running.interrupt = Math.max(running.interrupt, INTERRUPT_SAFE) as InterruptLevel;
						return wake(executionId);
					}),
				);
			}).pipe(Effect.orDie),

		interruptUnsafe: (_workflow, executionId) =>
			Effect.gen(function* () {
				if (!(yield* store.interrupt(executionId, INTERRUPT_UNSAFE))) return;
				yield* sql.afterCommit(
					Effect.suspend(() => {
						const running = live.get(executionId);
						if (!running) return wake(executionId);
						running.interrupt = INTERRUPT_UNSAFE;
						running.pending = true;
						const fiber = running.fiber;
						// Forked: the caller may be inside the run it interrupts.
						return fiber
							? Effect.asVoid(Effect.forkIn(Fiber.interrupt(fiber), engineScope))
							: Effect.void;
					}),
				);
			}).pipe(Effect.orDie),

		resume: (_workflow, executionId) =>
			Effect.gen(function* () {
				if (!(yield* store.resume(executionId))) return;
				yield* wakeAfterCommit(executionId);
			}).pipe(Effect.orDie),

		activityExecute: (activity: Activity.Any, attempt: number) =>
			Effect.gen(function* () {
				const instance = yield* WorkflowEngine.WorkflowInstance;
				const stored = yield* store.activity(instance.executionId, activity.name, attempt);
				if (Option.isSome(stored)) {
					return new Workflow.Complete({ exit: yield* decodeExit(stored.value) });
				}
				// A pending interrupt replays only to rebuild compensations, so it must
				// not run new activities. Finalizers run once `interrupted` is set.
				const running = live.get(instance.executionId);
				if (running && running.interrupt !== INTERRUPT_NONE && !instance.interrupted) {
					return new Workflow.Suspended({});
				}
				const activityInstance = WorkflowEngine.WorkflowInstance.initial(
					instance.workflow,
					instance.executionId,
				);
				activityInstance.interrupted = instance.interrupted;
				const result = yield* activity.executeEncoded.pipe(
					Workflow.intoResult,
					Effect.provideService(WorkflowEngine.WorkflowInstance, activityInstance),
				);
				if (result._tag === "Complete") {
					yield* store.recordActivity(
						instance.executionId,
						activity.name,
						attempt,
						yield* encodeExit(result.exit),
					);
				}
				return result;
			}).pipe(Effect.orDie),

		deferredResult: (deferred) =>
			Effect.gen(function* () {
				const instance = yield* WorkflowEngine.WorkflowInstance;
				const stored = yield* store.deferred(instance.executionId, deferred.name);
				if (Option.isNone(stored)) return Option.none();
				return Option.some(yield* decodeExit(stored.value));
			}).pipe(Effect.orDie),

		deferredDone: ({ executionId, deferredName, exit }) =>
			Effect.gen(function* () {
				const encoded = yield* encodeExit(exit);
				if (!(yield* store.completeDeferred(executionId, deferredName, encoded))) return;
				const wakeRun = Effect.andThen(
					deferredState.deferredDone(executionId, deferredName),
					wake(executionId),
				);
				const instance = yield* Effect.serviceOption(WorkflowEngine.WorkflowInstance);
				// A run cannot wait for its own preemption: the engine's scope owns that wake.
				const ownRun = Option.isSome(instance) && instance.value.executionId === executionId;
				yield* sql.afterCommit(
					ownRun ? Effect.asVoid(Effect.forkIn(wakeRun, engineScope)) : wakeRun,
				);
			}).pipe(Effect.orDie),

		scheduleClock: (_workflow, { executionId, clock }) =>
			Effect.gen(function* () {
				const now = yield* Clock.currentTimeMillis;
				const wakeAt = now + Duration.toMillis(clock.duration);
				const exit = yield* firedClockExit(clock);
				if (!(yield* store.scheduleClock(executionId, clock, exit, wakeAt))) return;
				yield* sql.afterCommit(requestAlarm(new Date(wakeAt)));
			}).pipe(Effect.orDie),
	});

	const readResult = (workflow: Workflow.Any, executionId: string) =>
		Effect.gen(function* () {
			const row = yield* store.execution(executionId);
			if (!row || row.result === null) return Option.none<Workflow.Result<unknown, unknown>>();
			if (row.state === "died") return yield* Effect.failCause(yield* decodeCause(row.result));
			if (row.state === "running") return Option.none<Workflow.Result<unknown, unknown>>();
			return Option.some(yield* decodeResult(workflow, row.result));
		});

	const registeredNames = () => JSON.stringify([...registrations.keys()]);

	const recover: Interface["recover"] = Effect.gen(function* () {
		const now = yield* Clock.currentTimeMillis;
		for (const clock of yield* store.dueClocks(now)) {
			yield* store.fireClock(clock);
		}
		for (const executionId of yield* store.runnable(registeredNames())) {
			yield* wake(executionId);
		}
	}).pipe(Effect.orDie);

	const nextDeadline: Interface["nextDeadline"] = Effect.gen(function* () {
		const clock = yield* store.nextClock;
		const running = yield* store.anyRunnable(registeredNames());
		const guard = running ? yield* guardDeadline : undefined;
		const deadlines = [clock === undefined ? undefined : new Date(clock), guard].filter(
			(deadline): deadline is Date => deadline !== undefined,
		);
		if (deadlines.length === 0) return Option.none<Date>();
		return Option.some(new Date(Math.min(...deadlines.map((deadline) => deadline.getTime()))));
	}).pipe(Effect.orDie);

	const idle: Interface["idle"] = Effect.suspend(() => {
		if (live.size === 0) return Effect.succeed(false);
		idleSignal ??= Deferred.makeUnsafe<void>();
		return Effect.as(Deferred.await(idleSignal), true);
	});

	const ended: Interface["ended"] = (executionIds) =>
		executionIds.length === 0
			? Effect.succeed(new Set<string>())
			: store.ended(JSON.stringify(executionIds)).pipe(Effect.orDie);

	return { engine, upkeep: Service.of({ recover, nextDeadline, idle, ended }) };
});

/**
 * The engine and its upkeep, over the app's `SqlClient`. Provide `Alarm` to
 * let it ask for `recover` at its deadlines.
 */
export const layer: Layer.Layer<
	WorkflowEngine.WorkflowEngine | Service,
	never,
	SqlClient.SqlClient
> = Layer.effectContext(
	Effect.map(make, ({ engine, upkeep }) =>
		Context.make(WorkflowEngine.WorkflowEngine, engine).pipe(Context.add(Service, upkeep)),
	),
);

interface Registration {
	readonly workflow: Workflow.Any;
	readonly execute: (
		payload: object,
		executionId: string,
	) => Effect.Effect<
		unknown,
		unknown,
		WorkflowEngine.WorkflowInstance | WorkflowEngine.WorkflowEngine
	>;
	readonly scope: Scope.Scope;
}

const INTERRUPT_NONE = 0;
const INTERRUPT_SAFE = 1;
const INTERRUPT_UNSAFE = 2;
type InterruptLevel = typeof INTERRUPT_NONE | typeof INTERRUPT_SAFE | typeof INTERRUPT_UNSAFE;

/** An execution being driven in this isolate. */
interface LiveExecution {
	/** Whether a wake arrived that the driver has not yet looked at. */
	pending: boolean;
	interrupt: InterruptLevel;
	instance: WorkflowEngine.WorkflowInstance["Service"] | undefined;
	fiber: Fiber.Fiber<Workflow.Result<unknown, unknown>> | undefined;
	/**
	 * Parent of every run's scope. Scopes of runs that suspended stay open under
	 * it, so their finalizers last until the execution finishes in this isolate.
	 */
	scope: Scope.Closeable;
	/** Done once the driver stops: the execution has settled, for now. */
	readonly settled: Deferred.Deferred<void>;
}

/**
 * - `running`: has work to do; it runs, or `recover` runs it.
 * - `suspended`: waits for a deferred, a clock or a child.
 * - `failed`: suspended by `Workflow.SuspendOnFailure`; only an explicit resume or interrupt wakes it.
 * - `complete`: holds its result.
 * - `died`: its run died with a defect it did not capture, kept as its cause.
 */
type ExecutionState = "running" | "suspended" | "failed" | "complete" | "died";

interface ExecutionRow {
	readonly executionId: string;
	readonly workflow: string;
	readonly payload: string;
	readonly state: ExecutionState;
	readonly result: string | null;
	readonly wakes: number;
	readonly interrupt: InterruptLevel;
}

interface DueClock {
	readonly executionId: string;
	readonly deferred: string;
	readonly name: string;
	readonly exit: string;
}

/**
 * The engine's tables. They belong to the engine, not the app's schema, and
 * are made here so the engine works on any SQLite database it is given.
 */
const createTables = (sql: SqlClient.SqlClient) =>
	Effect.forEach(
		[
			sql`create table if not exists workflow_execution (
				execution_id text primary key,
				workflow text not null,
				payload text not null,
				state text not null check (state in ('running', 'suspended', 'failed', 'complete', 'died')),
				result text,
				wakes integer not null default 0,
				interrupt integer not null default 0 check (interrupt in (0, 1, 2)),
				updated_at integer not null
			)`,
			sql`create index if not exists workflow_execution_running_idx
				on workflow_execution (workflow) where state = 'running'`,
			sql`create table if not exists workflow_parent (
				execution_id text not null references workflow_execution (execution_id) on delete cascade,
				parent_id text not null,
				primary key (execution_id, parent_id)
			)`,
			sql`create table if not exists workflow_activity (
				execution_id text not null references workflow_execution (execution_id) on delete cascade,
				name text not null,
				attempt integer not null,
				exit text not null,
				primary key (execution_id, name, attempt)
			)`,
			sql`create table if not exists workflow_deferred (
				execution_id text not null,
				name text not null,
				exit text not null,
				primary key (execution_id, name)
			)`,
			sql`create table if not exists workflow_clock (
				execution_id text not null references workflow_execution (execution_id) on delete cascade,
				name text not null,
				deferred text not null,
				exit text not null,
				wake_at integer not null,
				primary key (execution_id, name)
			)`,
			sql`create index if not exists workflow_clock_wake_idx on workflow_clock (wake_at)`,
		],
		(statement) => statement,
		{ discard: true },
	);

/** The engine's reads and writes. Each write is one transaction, or a savepoint in the caller's. */
const makeStore = (sql: SqlClient.SqlClient) => {
	const now = Clock.currentTimeMillis;

	const execution = (executionId: string) =>
		Effect.map(
			sql<{
				execution_id: string;
				workflow: string;
				payload: string;
				state: ExecutionState;
				result: string | null;
				wakes: number;
				interrupt: InterruptLevel;
			}>`select execution_id, workflow, payload, state, result, wakes, interrupt
				from workflow_execution where execution_id = ${executionId}`,
			([row]): ExecutionRow | undefined =>
				row && {
					executionId: row.execution_id,
					workflow: row.workflow,
					payload: row.payload,
					state: row.state,
					result: row.result,
					wakes: Number(row.wakes),
					interrupt: Number(row.interrupt) as InterruptLevel,
				},
		);

	/** Marks a waiting execution running again, counting the wake. Whether it was woken. */
	const markWoken = (executionId: string, from: ReadonlyArray<ExecutionState>) =>
		Effect.flatMap(now, (millis) =>
			Effect.map(
				sql<{ execution_id: string }>`update workflow_execution
					set state = 'running', result = case when state = 'running' then result else null end,
						wakes = wakes + 1, updated_at = ${millis}
					where execution_id = ${executionId}
						and state in (select value from json_each(${JSON.stringify(from)}))
					returning execution_id`,
				(rows) => rows.length > 0,
			),
		);

	return {
		execution,

		start: (options: {
			readonly executionId: string;
			readonly workflow: string;
			readonly payload: string;
			readonly parent: string | undefined;
		}) =>
			sql.withTransaction(
				Effect.gen(function* () {
					const millis = yield* now;
					yield* sql`insert into workflow_execution (execution_id, workflow, payload, state, updated_at)
						values (${options.executionId}, ${options.workflow}, ${options.payload}, 'running', ${millis})
						on conflict (execution_id) do nothing`;
					if (options.parent === undefined) return;
					yield* sql`insert into workflow_parent (execution_id, parent_id)
						select ${options.executionId}, ${options.parent}
						where exists (select 1 from workflow_execution
							where execution_id = ${options.executionId} and state not in ('complete', 'died'))
						on conflict do nothing`;
				}),
			),

		/** Records a suspension unless a wake arrived since the run read `row`. */
		suspend: (row: ExecutionRow, state: "suspended" | "failed", result: string) =>
			Effect.flatMap(
				now,
				(millis) =>
					sql`update workflow_execution set state = ${state}, result = ${result}, updated_at = ${millis}
						where execution_id = ${row.executionId} and state = 'running' and wakes = ${row.wakes}`,
			),

		/**
		 * Keeps the result for duplicate starts and polls. Only unfinished runs
		 * need their payload, activities, deferreds and clocks. The
		 * parents to wake: those still waiting for it, now marked running.
		 */
		finish: (executionId: string, state: "complete" | "died", result: string) =>
			sql.withTransaction(
				Effect.gen(function* () {
					const millis = yield* now;
					yield* sql`update workflow_execution
						set state = ${state}, result = ${result}, payload = '{}', interrupt = 0, updated_at = ${millis}
						where execution_id = ${executionId}`;
					const parents = yield* sql<{ parent_id: string }>`delete from workflow_parent
						where execution_id = ${executionId} returning parent_id`;
					yield* sql`delete from workflow_activity where execution_id = ${executionId}`;
					yield* sql`delete from workflow_deferred where execution_id = ${executionId}`;
					yield* sql`delete from workflow_clock where execution_id = ${executionId}`;
					const woken: string[] = [];
					for (const { parent_id } of parents) {
						if (yield* markWoken(parent_id, ["running", "suspended"])) woken.push(parent_id);
					}
					return woken;
				}),
			),

		/** Flags an unfinished execution for interruption and wakes it. Whether there was one. */
		interrupt: (executionId: string, level: typeof INTERRUPT_SAFE | typeof INTERRUPT_UNSAFE) =>
			Effect.flatMap(now, (millis) =>
				Effect.map(
					sql<{ execution_id: string }>`update workflow_execution
						set interrupt = max(interrupt, ${level}), state = 'running',
							result = case when state = 'running' then result else null end,
							wakes = wakes + 1, updated_at = ${millis}
						where execution_id = ${executionId} and state not in ('complete', 'died')
						returning execution_id`,
					(rows) => rows.length > 0,
				),
			),

		resume: (executionId: string) => markWoken(executionId, ["running", "suspended", "failed"]),

		activity: (executionId: string, name: string, attempt: number) =>
			Effect.map(
				sql<{ exit: string }>`select exit from workflow_activity
					where execution_id = ${executionId} and name = ${name} and attempt = ${attempt}`,
				([row]) => Option.fromUndefinedOr(row?.exit),
			),

		recordActivity: (executionId: string, name: string, attempt: number, exit: string) =>
			sql`insert into workflow_activity (execution_id, name, attempt, exit)
				values (${executionId}, ${name}, ${attempt}, ${exit})
				on conflict do nothing`,

		deferred: (executionId: string, name: string) =>
			Effect.map(
				sql<{ exit: string }>`select exit from workflow_deferred
					where execution_id = ${executionId} and name = ${name}`,
				([row]) => Option.fromUndefinedOr(row?.exit),
			),

		/**
		 * Stores the deferred's first completion and wakes its execution.
		 * Whether this was the first: a later one, or one for an execution that
		 * has finished, is accepted and dropped.
		 */
		completeDeferred: (executionId: string, name: string, exit: string) =>
			sql.withTransaction(
				Effect.gen(function* () {
					const [finished] = yield* sql`select 1 as finished from workflow_execution
						where execution_id = ${executionId} and state in ('complete', 'died')`;
					if (finished) return false;
					const inserted = yield* sql`insert into workflow_deferred (execution_id, name, exit)
						values (${executionId}, ${name}, ${exit})
						on conflict do nothing returning name`;
					if (inserted.length === 0) return false;
					yield* markWoken(executionId, ["running", "suspended"]);
					return true;
				}),
			),

		/** Stores a clock unless its deferred has already completed. Whether it was new. */
		scheduleClock: (
			executionId: string,
			clock: DurableClock.DurableClock,
			exit: string,
			wakeAt: number,
		) =>
			Effect.map(
				sql<{
					name: string;
				}>`insert into workflow_clock (execution_id, name, deferred, exit, wake_at)
					select ${executionId}, ${clock.name}, ${clock.deferred.name}, ${exit}, ${wakeAt}
					where exists (select 1 from workflow_execution
							where execution_id = ${executionId} and state not in ('complete', 'died'))
						and not exists (select 1 from workflow_deferred
							where execution_id = ${executionId} and name = ${clock.deferred.name})
					on conflict do nothing returning name`,
				(rows) => rows.length > 0,
			),

		dueClocks: (millis: number) =>
			Effect.map(
				sql<{ execution_id: string; name: string; deferred: string; exit: string }>`
					select execution_id, name, deferred, exit from workflow_clock
					where wake_at <= ${millis} order by wake_at`,
				(rows): ReadonlyArray<DueClock> =>
					rows.map((row) => ({
						executionId: row.execution_id,
						name: row.name,
						deferred: row.deferred,
						exit: row.exit,
					})),
			),

		nextClock: Effect.map(
			sql<{ wake_at: number | null }>`select min(wake_at) as wake_at from workflow_clock`,
			([row]) => (row?.wake_at == null ? undefined : Number(row.wake_at)),
		),

		/** Fires a due clock: completes its deferred, which wakes its execution. */
		fireClock: (clock: DueClock) =>
			sql.withTransaction(
				Effect.gen(function* () {
					yield* sql`delete from workflow_clock
						where execution_id = ${clock.executionId} and name = ${clock.name}`;
					yield* sql`insert into workflow_deferred (execution_id, name, exit)
						values (${clock.executionId}, ${clock.deferred}, ${clock.exit})
						on conflict do nothing`;
					yield* markWoken(clock.executionId, ["running", "suspended"]);
				}),
			),

		/** The executions of registered workflows marked running. */
		runnable: (registered: string) =>
			Effect.map(
				sql<{ execution_id: string }>`select execution_id from workflow_execution
					where state = 'running' and workflow in (select value from json_each(${registered}))
					order by updated_at`,
				(rows) => rows.map((row) => row.execution_id),
			),

		/** Of the executions in the JSON array `executionIds`, those that have ended. */
		ended: (executionIds: string) =>
			Effect.map(
				sql<{ execution_id: string }>`select execution_id from workflow_execution
					where state in ('complete', 'died')
						and execution_id in (select value from json_each(${executionIds}))`,
				(rows): ReadonlySet<string> => new Set(rows.map((row) => row.execution_id)),
			),

		anyRunnable: (registered: string) =>
			Effect.map(
				sql`select 1 as running from workflow_execution
					where state = 'running' and workflow in (select value from json_each(${registered}))
					limit 1`,
				(rows) => rows.length > 0,
			),
	};
};

/** Reuses `previous` while it is still an empty child of `parent`, as Effect's engines do. */
const reuseOrForkScope = (previous: Scope.Closeable | undefined, parent: Scope.Scope) =>
	previous !== undefined && previous.parent === parent && previous.state._tag === "Empty"
		? previous
		: Scope.forkUnsafe(parent);

/**
 * Effect's marker for the execution whose `Activity.retry` a fiber is inside.
 * Its engines clear it for each run; the key is Effect's, so this is the same reference.
 */
const RetryingExecution = Context.Reference<string | undefined>(
	"effect/workflow/Activity/RetryingExecution",
	{ defaultValue: () => undefined },
);

const AnyOrVoid = Schema.Union([Schema.Undefined, Schema.Any]);

/**
 * An exit whose values are already JSON encoded, as activities and deferreds
 * hand them to the engine, as JSON text.
 */
const StoredExit = Schema.fromJsonString(
	Schema.toCodecJson(Schema.Exit(AnyOrVoid, AnyOrVoid, Schema.Defect())),
);

const encodeExit = (exit: Exit.Exit<unknown, unknown>) =>
	Schema.encodeEffect(StoredExit)(exit).pipe(Effect.orDie);

const decodeExit = (text: string) =>
	Schema.decodeEffect(StoredExit)(text).pipe(Effect.orDie) as Effect.Effect<
		Exit.Exit<unknown, unknown>
	>;

const StoredCause = Schema.fromJsonString(
	Schema.toCodecJson(Schema.Cause(Schema.Never, Schema.Defect())),
);

const encodeCause = (cause: Cause.Cause<unknown>) =>
	Schema.encodeSync(StoredCause)(Cause.die(Cause.squash(cause)));

const decodeCause = (text: string) =>
	Schema.decodeEffect(StoredCause)(text).pipe(Effect.orDie) as Effect.Effect<Cause.Cause<never>>;

/**
 * The codecs of a workflow's payload and result as JSON text. A lane's or
 * engine's workflows' schemas need no services, so treating them as such is safe.
 */
const codecs = new WeakMap<
	Workflow.Any,
	{
		readonly payload: Schema.Codec<object, string>;
		readonly result: Schema.Codec<Workflow.Result<unknown, unknown>, string>;
	}
>();

const codecsFor = (workflow: Workflow.Any) => {
	let found = codecs.get(workflow);
	if (!found) {
		found = {
			payload: Schema.fromJsonString(
				Schema.toCodecJson(workflow.payloadSchema),
			) as unknown as Schema.Codec<object, string>,
			result: Schema.fromJsonString(
				Schema.toCodecJson(
					Workflow.Result({ success: workflow.successSchema, error: workflow.errorSchema }),
				),
			) as unknown as Schema.Codec<Workflow.Result<unknown, unknown>, string>,
		};
		codecs.set(workflow, found);
	}
	return found;
};

const encodePayload = (workflow: Workflow.Any, payload: object) =>
	Schema.encodeEffect(codecsFor(workflow).payload)(payload).pipe(Effect.orDie);

const decodePayload = (workflow: Workflow.Any, payload: string) =>
	Schema.decodeEffect(codecsFor(workflow).payload)(payload).pipe(Effect.orDie);

const encodeResult = (workflow: Workflow.Any, result: Workflow.Result<unknown, unknown>) =>
	Schema.encodeEffect(codecsFor(workflow).result)(result).pipe(Effect.orDie);

const decodeResult = (workflow: Workflow.Any, result: string) =>
	Schema.decodeEffect(codecsFor(workflow).result)(result).pipe(Effect.orDie);

/** What a fired clock completes its deferred with, encoded as `deferredDone` would store it. */
const firedClockExit = (clock: DurableClock.DurableClock) =>
	// A clock's deferred is void, whose schema needs no services.
	(
		Schema.encodeEffect(clock.deferred.exitSchema)(Exit.void) as Effect.Effect<unknown, unknown>
	).pipe(
		Effect.flatMap((exit) => encodeExit(exit as Exit.Exit<unknown, unknown>)),
		Effect.orDie,
	);
