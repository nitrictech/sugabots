/**
 * The Node engine commits a durable deferred in the transaction that changed
 * the turn. Here PostgreSQL holds that promise until the execution's SQLite
 * journal has accepted it. Both stores use the same first-writer-wins key.
 */
import {
	approvalDecided,
	approvalWithdrawn,
	interruptRequested,
	Turn,
} from "@sugabots/bot-loop/turn.workflow";
import type { Turns } from "@sugabots/core/chats/turns/turns";
import { Database, query } from "@sugabots/core/database/database";
import { Lanes } from "@sugabots/core/workflows/lanes";
import { sql } from "drizzle-orm";
import { Duration, Effect, Exit, Layer, Option, Schema } from "effect";
import { type DurableDeferred, WorkflowEngine } from "effect/workflow";
import { needsEnding } from "./recovery.ts";

// The adapter retries transport failures indefinitely. A failed start must
// leave its lane in "starting" for reconciliation. A missing poll result
// never releases a lane.
const LANE_TIMEOUT = Duration.seconds(5);

/**
 * Only the services sending signals (turn controls and lane handoffs) get
 * this engine. The workflow's own races and the alarm use the real engine.
 */
export const signalEngineLayer = Layer.effect(
	WorkflowEngine.WorkflowEngine,
	Effect.gen(function* () {
		const engine = yield* WorkflowEngine.WorkflowEngine;
		const database = yield* Database;
		return WorkflowEngine.WorkflowEngine.of({
			...engine,
			execute: (workflow, options) =>
				engine.execute(workflow, options).pipe(
					Effect.timeoutOrElse({
						duration: LANE_TIMEOUT,
						orElse: () =>
							Effect.die(new Error("Turn start timed out, leaving the lane for repair")),
					}),
				),
			poll: (workflow, executionId) =>
				engine.poll(workflow, executionId).pipe(
					Effect.flatMap((result) => {
						if (
							Option.isNone(result) ||
							result.value._tag !== "Complete" ||
							Exit.isSuccess(result.value.exit)
						)
							return Effect.succeed(result);
						return needsEnding(executionId).pipe(
							Effect.provideService(Database, database),
							Effect.map((active) => (active ? Option.none() : result)),
						);
					}),
					Effect.timeoutOrElse({
						duration: LANE_TIMEOUT,
						orElse: () =>
							Effect.logWarning("Turn poll timed out", { executionId }).pipe(
								Effect.as(Option.none()),
							),
					}),
				),
			deferredDone: (_, { workflowName, executionId, deferredName, exit }) => {
				const deferred = turnDeferred(deferredName);
				if (workflowName !== Turn._tag || Exit.isFailure(exit) || !deferred) {
					return Effect.die(new Error(`Unsupported signal ${workflowName}/${deferredName}`));
				}
				const value = Schema.encodeUnknownSync(Schema.toCodecJson(deferred.successSchema))(
					exit.value,
				);
				// The services can repeat this after commit. A duplicate that
				// arrives after deletion is harmless to the Durable Object too.
				const insert = sql`
					insert into workerd_signal (execution_id, deferred_name, value)
					values (${executionId}, ${deferredName}, ${JSON.stringify(value)}::jsonb)
					on conflict do nothing
				`;
				return database
					.execute((db) => db.execute(insert, "objects"))
					.pipe(Effect.orDie, Effect.asVoid);
			},
		});
	}),
);

type TurnDeferred = DurableDeferred.DurableDeferred<Schema.Void | typeof Turns.ApprovalDecision>;

function turnDeferred(name: string): TurnDeferred | undefined {
	if (name === interruptRequested.name) return interruptRequested;
	const withdrawn = /^approval\/([^/]+)\/withdrawn$/.exec(name);
	if (withdrawn?.[1]) return approvalWithdrawn(withdrawn[1]);
	const decision = /^approval\/([^/]+)$/.exec(name);
	if (decision?.[1]) return approvalDecided(decision[1]);
	const grant = /^laneGranted\/(.+)$/.exec(name);
	if (grant?.[1]) return Lanes.laneGranted(grant[1]);
	return undefined;
}

const Signal = Schema.Struct({
	execution_id: Schema.String,
	deferred_name: Schema.String,
	value: Schema.Unknown,
	attempts: Schema.Int,
});

const BATCH_SIZE = 4;
const LEASE_SECONDS = 60;
const DELIVERY_TIMEOUT = Duration.seconds(20);
const MAX_BACKOFF_SECONDS = 300;

const send = (signal: typeof Signal.Type) =>
	Effect.gen(function* () {
		const deferred = turnDeferred(signal.deferred_name);
		if (!deferred) return yield* Effect.die(new Error("Unrecognized turn signal"));
		const value = yield* Schema.decodeUnknownEffect(Schema.toCodecJson(deferred.successSchema))(
			signal.value,
		);
		const engine = yield* WorkflowEngine.WorkflowEngine;
		// The adapter can store a deferred on an empty object without waking
		// anything. Keep the signal until the execution has a durable result.
		const result = yield* engine.poll(Turn, signal.execution_id);
		if (Option.isNone(result)) return yield* Effect.fail("Execution not yet visible");
		yield* engine.deferredDone(deferred, {
			workflowName: Turn._tag,
			executionId: signal.execution_id,
			deferredName: signal.deferred_name,
			exit: Exit.succeed(value),
		});
	});

const deliver = (row: unknown) =>
	Effect.gen(function* () {
		const signal = yield* Schema.decodeUnknownEffect(Signal)(row);
		const { execution_id, deferred_name, attempts } = signal;
		const claim = sql`execution_id = ${execution_id} and deferred_name = ${deferred_name} and attempts = ${attempts}`;
		const delivered = yield* Effect.exit(send(signal).pipe(Effect.timeout(DELIVERY_TIMEOUT)));
		if (Exit.isSuccess(delivered)) {
			yield* query((db) => db.execute(sql`delete from workerd_signal where ${claim}`, "objects"));
			return;
		}
		yield* Effect.logWarning(
			"Retrying a turn signal",
			{ execution_id, deferred_name, attempts },
			delivered.cause,
		);
		const seconds = Math.min(2 ** attempts, MAX_BACKOFF_SECONDS);
		const retry = sql`
			update workerd_signal set next_attempt_at = now() + make_interval(secs => ${seconds})
			where ${claim}
		`;
		yield* query((db) => db.execute(retry, "objects"));
	}).pipe(
		Effect.catchCause((cause) => Effect.logError("Turn signal left for the next lease", cause)),
	);

/**
 * Claim one batch in a single statement. No transaction stays open across
 * RPC. A crash before acknowledgment leaves the signal due again when the
 * lease expires. A late acknowledgment can't delete a newer claim.
 */
export const deliverSignals = Effect.gen(function* () {
	const claim = sql`
		update workerd_signal
		set attempts = attempts + 1,
			next_attempt_at = now() + make_interval(secs => ${LEASE_SECONDS})
		where (execution_id, deferred_name) in (
			select execution_id, deferred_name from workerd_signal
			where next_attempt_at <= now()
			order by next_attempt_at, created_at
			limit ${BATCH_SIZE}
			for update skip locked
		)
		returning execution_id, deferred_name, value, attempts
	`;
	const batch = yield* query((db) => db.execute<Record<string, unknown>>(claim, "objects"));
	yield* Effect.forEach(batch, deliver, { concurrency: BATCH_SIZE, discard: true });
});
