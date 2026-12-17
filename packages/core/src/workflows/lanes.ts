export * as Lanes from "./lanes.ts";

import { createHash } from "node:crypto";
import type { Activities } from "@sugabots/workflow/activities";
import { WorkflowEngines } from "@sugabots/workflow/engine";
import { asc, eq, type SQL, type SQLWrapper, sql } from "drizzle-orm";
import { Context, Effect, Exit, Layer, Option, Schema } from "effect";
import { Activity, DurableDeferred, type Workflow, WorkflowEngine } from "effect/workflow";
import { afterCommit, Database, query, transaction } from "../database/database.ts";
import { among } from "../database/sql.ts";
import { processLayer, Tier } from "../tiers.ts";
import { lane, laneRequest } from "./sql.ts";

/**
 * Lanes run one workflow execution at a time per key, whichever engine runs
 * it, and hold the requests that arrive while one is running.
 *
 * The engine keeps its executions in the same database, so a lane is handed
 * to a workflow and the workflow is started in one transaction: the caller's.
 * The execution runs once that commits, and never for a write that rolled
 * back. Starting is idempotent, since the execution id comes from the payload.
 */
export interface Interface {
	/** Starts the workflow now if the lane is idle; otherwise leaves it to wait, by `whenBusy`. */
	readonly admit: <W extends Workflow.Any>(
		request: {
			readonly key: string;
			/** What the lane's work is about (a chat, say), for `laneBusy`. */
			readonly subject?: string;
			readonly workflow: W;
			readonly payload: W["payloadSchema"]["Type"];
			/**
			 * For `coalesce`: whether this request may join the waiting request
			 * whose payload is `waiting`. Any, when unset.
			 */
			readonly joins?: (waiting: W["payloadSchema"]["Type"]) => boolean;
		} & (WaitingPolicy | ResumePolicy),
	) => Effect.Effect<Admission>;
	/**
	 * Hands the lane to the oldest queued request, starting a new workflow or
	 * waking the execution waiting to resume. Safe to repeat after the lane
	 * has moved on. An execution that doesn't hold the lane gives up the
	 * requests it has waiting there instead, as it is ending.
	 */
	readonly release: (execution: {
		readonly key: string;
		readonly executionId: string;
	}) => Effect.Effect<void>;
	/**
	 * Drops the requests waiting in lanes about any of `subjects` for
	 * `workflows`, so they never start. What is already running is left alone.
	 */
	readonly dropWaiting: (
		subjects: ReadonlyArray<string>,
		workflows: ReadonlyArray<string>,
		matches?: (payload: SQLWrapper) => SQL,
	) => Effect.Effect<void>;
	/**
	 * Frees lanes still held by executions that have ended, completed or died,
	 * as one whose release failed has, and starts what waits in them. The host
	 * runs it when it starts and from its alarm.
	 */
	readonly reconcile: Effect.Effect<void>;
}

/**
 * What a request does when its lane is busy:
 * - `coalesce`: joins the oldest request already waiting that it `joins`
 *   (which keeps its payload), or waits.
 * - `replace`: gives a request already waiting its payload, or waits.
 * - `queue`: waits behind every request already waiting.
 */
export type WhenBusy = "coalesce" | "replace" | "queue";

type WaitingPolicy = { readonly whenBusy: WhenBusy; readonly resumeRound?: never };

/** Queues a suspended execution once, or reports that it holds the lane. */
type ResumePolicy = { readonly whenBusy: "resume"; readonly resumeRound: string };

/** The signal a queued execution waits for after its approvals were decided. */
export const laneGranted = (round: string) => DurableDeferred.make(`laneGranted/${round}`);

/** What became of a request: its workflow started, it waits, or it joined or replaced one waiting. */
export type Admission = "started" | "waiting" | "coalesced" | "replaced";

export class Service extends Context.Service<Service, Interface>()("@sugabots/core/Lanes") {
	declare readonly [Tier]: "process";
}

/**
 * The execution ID of a decoded request: a hash of the workflow's name and
 * idempotency key. Effect derives a different ID, so pass this ID explicitly
 * when starting or signalling a lane workflow.
 */
export const executionId = <W extends Workflow.Any>(
	workflow: W,
	payload: NoInfer<W["payloadSchema"]["Type"]>,
): string =>
	createHash("sha256")
		.update(`${workflow._tag}-${workflow.idempotencyKey(payload)}`)
		.digest("hex")
		.slice(0, 32);

/**
 * The engine's methods take a fully typed workflow, but a lane only knows
 * workflows by name. Lane workflows' schemas must work without services, so
 * treating one as the general workflow type is safe.
 */
const general = (workflow: Workflow.Any) =>
	workflow as unknown as Workflow.Workflow<
		string,
		Workflow.AnyStructSchema,
		Schema.Top,
		Schema.Top
	>;

/**
 * Whether any lane about `subject` is running one of `workflows`, as a
 * condition or a boolean column for a query: "is a bot answering in this chat". A lane holds
 * waiting requests only while it runs, so a running lane covers those too.
 */
export const laneBusy = (subject: SQLWrapper, workflows: ReadonlyArray<string>) =>
	sql<boolean>`exists (
		select 1 from ${lane}
		where ${lane.subject} = ${subject}
			and ${lane.state} <> 'idle'
			and ${lane.workflow} in (${sql.join(
				workflows.map((name) => sql`${name}`),
				sql`, `,
			)})
	)`.mapWith(Boolean);

/**
 * When the request that has waited longest in a lane about `subject` running
 * `workflow` was made, as an ISO timestamp to the millisecond, for a query;
 * null when none waits.
 */
export const waitingSince = (subject: SQLWrapper, workflow: string) =>
	sql<string | null>`(
		select strftime('%Y-%m-%dT%H:%M:%fZ', min(waiting.created_at) / 1000.0, 'unixepoch')
		from ${laneRequest} waiting
		join ${lane} on ${lane.key} = waiting.lane_key
		where ${lane.subject} = ${subject} and ${lane.workflow} = ${workflow}
	)`;

/**
 * Whether a lane about `subject` holds a request for `workflow` whose payload
 * `matches`, starting, running or waiting to start, as a condition for a
 * query. `matches` is given the payload as its JSON encoding.
 */
export const holdsRequest = (
	subject: SQLWrapper,
	workflow: string,
	matches: (payload: SQLWrapper) => SQL | undefined,
) =>
	sql<boolean>`(exists (
		select 1 from ${lane}
		where ${lane.subject} = ${subject}
			and ${lane.workflow} = ${workflow}
			and ${lane.state} <> 'idle'
			and ${matches(lane.payload) ?? sql`1`}
	) or exists (
		select 1 from ${laneRequest} waiting
		join ${lane} on ${lane.key} = waiting.lane_key
		where ${lane.subject} = ${subject}
			and waiting.workflow = ${workflow}
			and ${matches(sql`waiting.payload`) ?? sql`1`}
	))`.mapWith(Boolean);

/** The statement behind `Interface.dropWaiting`. */
const dropWaitingStatement = (
	subjects: ReadonlyArray<string>,
	workflows: ReadonlyArray<string>,
	matches?: (payload: SQLWrapper) => SQL,
) =>
	sql`delete from ${laneRequest}
		where ${laneRequest.id} in (
			select waiting.id from ${laneRequest} waiting
			join ${lane} on ${lane.key} = waiting.lane_key
			where ${among(lane.subject, subjects)}
				and ${lane.workflow} in (${sql.join(
					workflows.map((name) => sql`${name}`),
					sql`, `,
				)})
				and ${matches?.(sql`waiting.payload`) ?? sql`1`}
		)`;

/**
 * Waiting requests oldest first. Requests made in the same millisecond keep
 * the order they were written in, which their rowid records.
 */
const requestOrder = [asc(laneRequest.createdAt), asc(sql`${laneRequest}.rowid`)] as const;

/** Lanes for these workflows: the ones whose requests may wait, and so must be started later by name. */
export const make = (workflows: ReadonlyArray<Workflow.Any>) =>
	Effect.gen(function* () {
		const database = yield* Database;
		const engine = yield* WorkflowEngine.WorkflowEngine;
		const records = yield* Effect.serviceOption(WorkflowEngines.Service);
		const byName = new Map(workflows.map((workflow) => [workflow._tag, workflow]));
		const provide = Effect.provideService(Database, database);

		const workflowNamed = (name: string) => {
			const workflow = byName.get(name);
			if (!workflow) throw new Error(`No lanes are registered for workflow "${name}"`);
			return workflow;
		};

		/**
		 * The workflow a lane left behind holds, for `reconcile`; none for one no
		 * process runs, such as a workflow since removed, which is logged and left
		 * as it is, so one such lane never stops the others' repair.
		 */
		const repairableWorkflow = (row: { key: string; workflow: string }) => {
			const workflow = byName.get(row.workflow);
			return workflow
				? Effect.succeed(workflow)
				: Effect.as(
						Effect.logWarning("A lane holds a workflow no process runs, so it is left as it is", {
							key: row.key,
							workflow: row.workflow,
						}),
						undefined,
					);
		};

		/**
		 * Which of `executions` have ended. The SQLite engine records that durably,
		 * whether they completed or died. An engine without that record, as the
		 * in-memory one tests use, is polled: its runs' defects end them as complete.
		 */
		const ended = (
			executions: ReadonlyArray<{ readonly workflow: Workflow.Any; readonly executionId: string }>,
		): Effect.Effect<ReadonlySet<string>> =>
			Option.isSome(records)
				? records.value.ended(executions.map(({ executionId }) => executionId))
				: Effect.map(
						Effect.filter(executions, ({ workflow, executionId }) =>
							Effect.map(
								engine.poll(general(workflow), executionId) as Effect.Effect<
									Option.Option<Workflow.Result<unknown, unknown>>
								>,
								(result) => Option.isSome(result) && result.value._tag === "Complete",
							),
						),
						(found) => new Set(found.map(({ executionId }) => executionId)),
					);

		// A queued execution may have been interrupted before it got the lane,
		// or an idempotent start may find its execution already ended.
		const releaseIfFinished = (key: string, workflow: Workflow.Any, executionId: string) =>
			Effect.flatMap(ended([{ workflow, executionId }]), (found) =>
				found.has(executionId) ? Effect.suspend(() => release({ key, executionId })) : Effect.void,
			);

		/**
		 * Starts the lane's workflow in the enclosing transaction, so it runs once
		 * the handoff commits. It is detached from any execution the caller is
		 * part of, such as the one releasing the lane.
		 */
		const start = (key: string, workflow: Workflow.Any, executionId: string, payload: unknown) =>
			Effect.gen(function* () {
				yield* engine.execute(general(workflow), {
					executionId,
					payload: decodePayload(workflow, payload),
					discard: true,
					detached: true,
				}) as Effect.Effect<unknown>;
				yield* afterCommit(provide(releaseIfFinished(key, workflow, executionId)));
			});

		/** Hands the lane to a workflow, in the caller's transaction. */
		const occupy = (
			key: string,
			workflow: Workflow.Any,
			payload: unknown,
			alreadyExecuting = false,
		) =>
			Effect.gen(function* () {
				const id = executionId(workflow, decodePayload(workflow, payload));
				const round = approvalResumeRound(payload);
				yield* query((db) =>
					db
						.update(lane)
						.set({ state: "running", workflow: workflow._tag, executionId: id, payload })
						.where(eq(lane.key, key)),
				);
				if (alreadyExecuting) return;
				if (typeof round !== "string") {
					yield* start(key, workflow, id, payload);
					return;
				}
				// The durable grant and the handoff commit together. A replay can
				// read the grant even if the turn wasn't yet waiting for it.
				const granted = laneGranted(round);
				const grant = DurableDeferred.succeed(granted, {
					token: DurableDeferred.tokenFromExecutionId(granted, {
						workflow: general(workflow),
						executionId: id,
					}),
					value: undefined,
				}).pipe(Effect.provideService(WorkflowEngine.WorkflowEngine, engine));
				yield* grant;
				yield* afterCommit(provide(releaseIfFinished(key, workflow, id)));
			});

		const admit: Interface["admit"] = ({
			key,
			subject,
			workflow,
			payload,
			whenBusy,
			resumeRound,
			joins,
		}) =>
			transaction(
				Effect.gen(function* () {
					const encoded = encodePayload(workflow, payload);
					const retained =
						whenBusy === "resume" ? { ...encoded, resumeAfterApproval: resumeRound } : encoded;
					yield* query((db) =>
						db
							.insert(lane)
							.values({ key, subject })
							.onConflictDoUpdate({ target: lane.key, set: { subject: subject ?? null } }),
					);
					const [current] = yield* query((db) => db.select().from(lane).where(eq(lane.key, key)));
					const resuming = whenBusy === "resume" ? executionId(workflow, payload) : undefined;
					if (resuming && current?.executionId === resuming) return "started" as const;
					if (current?.state === "idle") {
						yield* occupy(key, workflow, encoded, whenBusy === "resume");
						return "started" as const;
					}
					const allWaiting = yield* query((db) =>
						db
							.select({
								id: laneRequest.id,
								payload: laneRequest.payload,
								workflow: laneRequest.workflow,
							})
							.from(laneRequest)
							.where(eq(laneRequest.laneKey, key))
							.orderBy(...requestOrder),
					);
					if (resuming) {
						for (const candidate of allWaiting) {
							if (candidate.workflow !== workflow._tag) continue;
							const queued = decodePayload(workflow, candidate.payload) as typeof payload;
							if (executionId(workflow, queued) !== resuming) continue;
							if (resumeRound && approvalResumeRound(candidate.payload) !== resumeRound) {
								yield* query((db) =>
									db
										.update(laneRequest)
										.set({ payload: retained })
										.where(eq(laneRequest.id, candidate.id)),
								);
							}
							return "waiting" as const;
						}
					}
					const waiting = allWaiting.find((candidate) => !approvalResumeRound(candidate.payload));
					if (
						whenBusy === "coalesce" &&
						allWaiting.some(
							(candidate) =>
								!approvalResumeRound(candidate.payload) &&
								(!joins || joins(decodePayload(workflow, candidate.payload) as typeof payload)),
						)
					) {
						return "coalesced" as const;
					}
					if (waiting && whenBusy === "replace") {
						yield* query((db) =>
							db
								.update(laneRequest)
								.set({ payload: encoded })
								.where(eq(laneRequest.id, waiting.id)),
						);
						return "replaced" as const;
					}
					yield* query((db) =>
						db
							.insert(laneRequest)
							.values({ laneKey: key, workflow: workflow._tag, payload: retained }),
					);
					return "waiting" as const;
				}),
			).pipe(provide);

		/**
		 * The oldest request waiting in the lane. Requests for the execution
		 * that is releasing it are dropped: starting that execution again would
		 * only attach to it as it finishes, and nothing would free the lane.
		 */
		const nextRequest = (key: string, releasing: string) =>
			Effect.gen(function* () {
				while (true) {
					const [next] = yield* query((db) =>
						db
							.select()
							.from(laneRequest)
							.where(eq(laneRequest.laneKey, key))
							.orderBy(...requestOrder)
							.limit(1),
					);
					if (!next) return undefined;
					const workflow = workflowNamed(next.workflow);
					if (executionId(workflow, decodePayload(workflow, next.payload)) !== releasing) {
						return next;
					}
					yield* query((db) => db.delete(laneRequest).where(eq(laneRequest.id, next.id)));
				}
			});

		/**
		 * Drops the requests waiting in the lane for the execution releasing it.
		 * In the caller's transaction.
		 */
		const dropRequestsOf = (key: string, releasing: string) =>
			Effect.gen(function* () {
				const waiting = yield* query((db) =>
					db
						.select({
							id: laneRequest.id,
							workflow: laneRequest.workflow,
							payload: laneRequest.payload,
						})
						.from(laneRequest)
						.where(eq(laneRequest.laneKey, key)),
				);
				for (const request of waiting) {
					const workflow = workflowNamed(request.workflow);
					const queued = executionId(workflow, decodePayload(workflow, request.payload));
					if (queued !== releasing) continue;
					yield* query((db) => db.delete(laneRequest).where(eq(laneRequest.id, request.id)));
				}
			});

		const release: Interface["release"] = ({ key, executionId }) =>
			transaction(
				Effect.gen(function* () {
					const [current] = yield* query((db) => db.select().from(lane).where(eq(lane.key, key)));
					// An execution releasing a lane it doesn't hold is ending, as one
					// interrupted while queued to resume is: it gives up its place, so
					// the lane is never handed to it once it has finished.
					if (current?.executionId !== executionId) {
						yield* dropRequestsOf(key, executionId);
						return;
					}
					const next = yield* nextRequest(key, executionId);
					if (!next) {
						yield* query((db) =>
							db
								.update(lane)
								.set({ state: "idle", workflow: null, executionId: null, payload: null })
								.where(eq(lane.key, key)),
						);
						return;
					}
					yield* query((db) => db.delete(laneRequest).where(eq(laneRequest.id, next.id)));
					yield* occupy(key, workflowNamed(next.workflow), next.payload);
				}),
			).pipe(provide);

		const reconcile: Interface["reconcile"] = Effect.gen(function* () {
			const running = yield* query((db) =>
				db
					.select({ key: lane.key, workflow: lane.workflow, executionId: lane.executionId })
					.from(lane)
					.where(eq(lane.state, "running")),
			);
			const held: Array<{ key: string; workflow: Workflow.Any; executionId: string }> = [];
			for (const row of running) {
				if (!row.workflow || !row.executionId) continue;
				const workflow = yield* repairableWorkflow({ key: row.key, workflow: row.workflow });
				if (workflow) held.push({ key: row.key, workflow, executionId: row.executionId });
			}
			const finished = yield* ended(held);
			// Only an ended execution's lane is freed. One still running keeps it.
			for (const { key, executionId } of held) {
				if (!finished.has(executionId)) continue;
				yield* release({ key, executionId }).pipe(
					Effect.catchCause((cause) =>
						Effect.logError("Freeing a lane held by an ended execution failed", cause, {
							key,
							executionId,
						}),
					),
				);
			}
		}).pipe(provide);

		const dropWaiting: Interface["dropWaiting"] = (subjects, workflows, matches) =>
			subjects.length === 0
				? Effect.void
				: query((db) => db.run(dropWaitingStatement(subjects, workflows, matches))).pipe(
						Effect.asVoid,
						provide,
					);

		return Service.of({ admit, release, dropWaiting, reconcile });
	});

/** Lanes for `workflows`, as {@link make} builds them. */
export const layerFor = (workflows: ReadonlyArray<Workflow.Any>) =>
	processLayer(Layer.effect(Service, make(workflows)));

/**
 * `definition`'s implementation, run in the lane `lane(payload)`. However the
 * body ends, the execution then releases the lane, as an activity of its own,
 * and the next request waiting in it starts.
 *
 * - A body that fails is logged, and `onFailure` runs before the lane is
 *   released, so the failure is recorded before newer work runs in the lane.
 * - `onReleased` runs once the lane is free, for what cannot happen while the
 *   execution holds it.
 * - A suspended body is not over: its execution keeps the lane until it
 *   resumes and ends.
 *
 * `onFailure` and `onReleased` name activities of `activities`, so `resolve`
 * can rebuild every activity the workflow runs, the lane's release included,
 * from its full name and the payload.
 */
export const workflow = <
	Name extends string,
	Payload extends Workflow.AnyStructSchema,
	R,
	Id,
	Shape,
	Definitions,
	Failure extends Activities.RecordingName<Shape, Definitions> = never,
	Released extends Activities.RecordingName<Shape, Definitions> = never,
>(
	definition: Workflow.Workflow<Name, Payload, typeof Schema.Void, typeof Schema.Never>,
	options: {
		readonly lane: (payload: Payload["Type"]) => string;
		readonly activities: Activities.Set<Payload["Type"], Id, Shape, Definitions>;
		readonly body: (payload: Payload["Type"]) => Effect.Effect<void, unknown, R>;
		/** The activity that records the body's failure. */
		readonly onFailure?: Failure;
		/** The activity to run once the lane is free. */
		readonly onReleased?: Released;
	},
) => {
	// `RecordingName` limits `name` to activities without an input that return
	// nothing and cannot fail, which is what this signature says.
	const ending = options.activities.activity as unknown as (
		name: Failure | Released,
		payload: Payload["Type"],
	) => Activity.Activity<
		typeof Schema.Void,
		typeof Schema.Never,
		Id | Activities.ServicesOf<Shape[Failure | Released]>
	>;
	const releaseLane = (payload: Payload["Type"]) =>
		Activity.make({
			name: RELEASE_LANE,
			execute: Effect.gen(function* () {
				const lanes = yield* Service;
				const { executionId } = yield* WorkflowEngine.WorkflowInstance;
				yield* lanes.release({ key: options.lane(payload), executionId });
			}),
		});
	return {
		definition,
		layer: definition.toLayer((payload) =>
			Effect.gen(function* () {
				const ended = yield* Effect.exit(options.body(payload));
				// A suspension interrupts the body, and the engine records the
				// execution as suspended only if it ends interrupted.
				const instance = yield* WorkflowEngine.WorkflowInstance;
				if (instance.suspended) return yield* Effect.interrupt;
				if (Exit.isFailure(ended)) {
					yield* Effect.logError(
						`The ${definition._tag} workflow failed`,
						{ referenceId: instance.executionId },
						ended.cause,
					);
					if (options.onFailure) yield* ending(options.onFailure, payload);
				}
				yield* releaseLane(payload);
				if (options.onReleased) yield* ending(options.onReleased, payload);
			}),
		),
		/** The activity of this workflow with this full name, rebuilt from the payload; `undefined` if none. */
		resolve: (
			fullName: string,
			payload: Payload["Type"],
		): Activity.Activity<Schema.Constraint, Schema.Constraint, unknown> | undefined =>
			fullName === RELEASE_LANE
				? // A specific activity is one of the general type; the schemas only narrow it.
					(releaseLane(payload) as never)
				: options.activities.resolve(fullName, payload),
	};
};

/** The name of the activity that releases a lane workflow's lane. */
const RELEASE_LANE = "releaseLane";

/** Older queued approvals have a boolean marker and are still resumed by their journaled timer. */
const approvalResumeRound = (payload: unknown) =>
	typeof payload === "object" && payload !== null && "resumeAfterApproval" in payload
		? payload.resumeAfterApproval
		: undefined;

const encodePayload = (workflow: Workflow.Any, payload: unknown): object =>
	Schema.encodeUnknownSync(
		Schema.toCodecJson(workflow.payloadSchema) as unknown as Schema.Codec<unknown, object>,
	)(payload);

const decodePayload = (workflow: Workflow.Any, payload: unknown): object =>
	Schema.decodeUnknownSync(
		Schema.toCodecJson(workflow.payloadSchema) as unknown as Schema.Codec<object, unknown>,
	)(payload);

/**
 * Runs `reconcile` once, as the layer starts. Later passes are the host's to
 * run, from the alarm that also recovers the workflow engine, so no fiber
 * outlives the request or alarm that started it.
 */
export const reconcileLayer = Layer.effectDiscard(
	Effect.flatMap(Service, (lanes) => lanes.reconcile).pipe(
		Effect.catchCause((cause) => Effect.logError("Reconciling lanes failed", cause)),
	),
).pipe(processLayer);
