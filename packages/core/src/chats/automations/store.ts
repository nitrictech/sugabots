export { AutomationNameTaken } from "@sugabots/contracts/errors/automations";
export * as AutomationStore from "./store.ts";

import { randomBytes } from "node:crypto";
import { AutomationNameTaken } from "@sugabots/contracts/errors/automations";
import type { UserText } from "@sugabots/errors";
import { and, asc, eq, inArray, isNotNull, isNull, lte, notInArray, or, sql } from "drizzle-orm";
import { Context, DateTime, Effect, Layer } from "effect";
import {
	query,
	queryCatching,
	serviceOperations,
	Transaction,
	transaction,
	writtenRow,
} from "../../database/database.ts";
import { isUniqueViolation } from "../../database/errors.ts";
import type * as schema from "../../database/schema.ts";
import {
	automation,
	automationFeed,
	automationRun,
	automationTrigger,
	bot,
	project,
} from "../../database/schema.ts";
import type { DoesStoredWork } from "../../proofs/does-stored-work.ts";
import type { Secrets } from "../../secrets/secrets.ts";
import { processLayer, Tier } from "../../tiers.ts";
import { lockProjectArchiveStatus } from "../../workspaces/projects/archive-admission.ts";
import { ChatEvents } from "../chat-events.ts";
import { ChatEvent } from "../events.ts";
import type { Turns } from "../turns/turns.ts";
import { inScope, lockTriggers, type Scope } from "./automation.ts";
import { lockAutomationSettlement } from "./execution.ts";
import { AutomationRuns } from "./runs.ts";

/**
 * The only writer of `automation`, `automation_trigger` and `run`:
 * what a project's lead bot does on its own, what starts it, and each run of it.
 *
 * A removed automation keeps its row, so its runs keep their history, and is
 * invisible to every command. A run is `queued` until its workflow starts
 * it, `running` until settlement records how it ended, and may be ending
 * meanwhile (`pending_terminal_state`) once something started ending it.
 * Accepting a run and ending one are announced.
 */
export interface Interface {
	readonly pauseProject: (
		workspaceId: string,
		projectId: string,
	) => Effect.Effect<void, never, Transaction>;
	readonly cancelProjectRuns: (
		workspaceId: string,
		projectId: string,
	) => Effect.Effect<void, never, Transaction>;
	readonly create: (
		definition: Definition &
			Pick<schema.AutomationRow, "workspaceId" | "projectId" | "createdById" | "createdByBotId">,
	) => Effect.Effect<schema.AutomationRow, AutomationNameTaken>;
	/**
	 * Changes an automation's definition, and clears that it paused itself when
	 * `pausedAfterFailuresAt` is null. `undefined` when there is no such automation.
	 */
	readonly update: (
		scope: Scope,
		definition: Definition & { pausedAfterFailuresAt?: null },
	) => Effect.Effect<schema.AutomationRow | undefined, AutomationNameTaken>;
	/**
	 * Removes an automation, pausing it and cancelling the runs still queued, and
	 * announces each of those runs ended. `false` when there is no such
	 * automation.
	 */
	readonly remove: (scope: Scope) => Effect.Effect<boolean>;
	/** Adds `triggers` to the automation `scope` names, in order. */
	readonly addTriggers: (
		scope: Scope,
		triggers: readonly TriggerValues[],
	) => Effect.Effect<schema.AutomationTriggerRow[]>;
	/** Rewrites one of the automation's triggers. `undefined` when it has no such trigger. */
	readonly updateTrigger: (
		scope: Scope,
		triggerId: string,
		values: TriggerValues,
	) => Effect.Effect<schema.AutomationTriggerRow | undefined>;
	/** `false` when the automation has no such trigger. */
	readonly removeTrigger: (scope: Scope, triggerId: string) => Effect.Effect<boolean>;
	/**
	 * Replaces a webhook trigger's secret with `encrypted`, encrypted with
	 * `Secrets`, or null for none. `false` when there is no such webhook
	 * trigger on the automation.
	 */
	readonly replaceWebhookSecret: (
		scope: Scope,
		triggerId: string,
		encrypted: string | null,
	) => Effect.Effect<boolean>;
	readonly lockDueRoutine: (
		now: Date,
		scope: Scope,
		triggerId: string,
	) => Effect.Effect<schema.AutomationTriggerRow | undefined>;
	readonly pauseAfterFailures: <P, I>(
		work: DoesStoredWork<P, I, "pauseAfterFailures">,
	) => Effect.Effect<void>;
	/** Sets when each routine next runs its automation; null while the automation is paused. */
	readonly scheduleNext: (
		next: ReadonlyArray<{ triggerId: string; at: Date | null }>,
	) => Effect.Effect<void>;
	/** Records a queued run whose chat was opened in the same transaction, and announces it. */
	readonly accept: (
		run: Pick<
			schema.RunRow,
			| "automationId"
			| "workspaceId"
			| "botId"
			| "chatId"
			| "triggerId"
			| "triggerKind"
			| "triggerIdentity"
			| "trigger"
			| "automationName"
			| "instructions"
			| "acceptedAt"
		>,
	) => Effect.Effect<schema.RunRow>;
	/**
	 * Marks a queued run running. Returns the run while it is queued or
	 * running, and `undefined` once it has ended.
	 */
	readonly start: (runId: string) => Effect.Effect<schema.RunRow | undefined>;
	/**
	 * Adds `ending` to how a running run is ending (see `endingAfter`), locking
	 * the run until the transaction ends. `true` when this started the ending.
	 *
	 * Lock order: settlement writes the run only after it has cancelled the
	 * run's work, so a transaction that ends a turn and then records the run's
	 * ending never waits on a turn that settlement holds.
	 */
	readonly recordEnding: (runId: string, ending: Turns.Ended) => Effect.Effect<boolean>;
	/**
	 * settle returns the run with its recorded outcome, or undefined when it
	 * was no longer running. Its pending outcome takes precedence over `settled`.
	 * A failure queues a pause for its automation after consecutive failures.
	 */
	readonly settle: (runId: string, settled: Settled) => Effect.Effect<schema.RunRow | undefined>;
	/**
	 * fail ends a queued or running run and announces its outcome. It uses
	 * `userMessage` for a failure when no outcome is already pending, and queues
	 * a pause as `settle` does.
	 */
	readonly fail: (runId: string, userMessage: UserText) => Effect.Effect<void>;
	/**
	 * Turns on again the automation `automationId` when it paused itself after
	 * failing. `true` when it did, so when its routines next run is due to be set again.
	 */
	readonly resumeAfterFailures: (automationId: string) => Effect.Effect<boolean>;
}

export class Service extends Context.Service<Service, Interface>()(
	"@sugabots/core/AutomationStore",
) {
	declare readonly [Tier]: "process";
}

export const make = Effect.gen(function* () {
	const operation = yield* serviceOperations<Interface>("AutomationStore");
	const { emit } = yield* ChatEvents.Service;
	const runs = yield* AutomationRuns.Service;

	/** The automation's feed, which lists the run. */
	const listingOf = (run: schema.RunRow) =>
		Effect.gen(function* () {
			const [feed] = yield* query((db) =>
				db
					.select({ rootChatId: automationFeed.chatId })
					.from(automationFeed)
					.where(eq(automationFeed.automationId, run.automationId))
					.limit(1),
			);
			if (!feed) {
				return yield* Effect.die(new Error("An automation run's automation has no feed"));
			}
			return { rootChatId: feed.rootChatId };
		});

	const queuePauseAfterFailures = (automationId: string) =>
		query((db) =>
			db
				.update(automation)
				.set({ pauseAfterFailuresPendingAt: sql`now()` })
				.where(
					and(
						eq(automation.id, automationId),
						enabledAutomation,
						isNull(automation.pauseAfterFailuresPendingAt),
						latestRunsFailed(automationId),
					),
				),
		);

	const finishRun = (runId: string, fallback: Settled, includeQueued: boolean) =>
		transaction(
			Effect.gen(function* () {
				const place = yield* lockRunForSettlement(runId);
				if (!place) return;
				const live = and(
					eq(automationRun.id, runId),
					inArray(automationRun.state, includeQueued ? ["queued", "running"] : ["running"]),
				);
				const [run] = yield* query((db) =>
					db.select().from(automationRun).where(live).for("update"),
				);
				if (!run) return;
				const settled = endingOf(run) ?? (place.archived ? { state: "cancelled" } : fallback);
				const finishedAt = yield* DateTime.nowAsDate;
				const recorded = yield* query((db) =>
					db
						.update(automationRun)
						.set({
							state: settled.state,
							error: settled.state === "failed" ? settled.error : null,
							finishedAt,
							pendingTerminalState: null,
							pendingTerminalError: null,
						})
						.where(live)
						.returning(),
				).pipe(Effect.flatMap(writtenRow("run")));
				yield* announceEnded(recorded);
				if (recorded.state === "failed") yield* queuePauseAfterFailures(recorded.automationId);
				return recorded;
			}),
		);

	/** Tells the workspace that a run's chat changed because the run ended. */
	const announceEnded = (run: schema.RunRow) =>
		Effect.gen(function* () {
			yield* emit([
				ChatEvent.RunSettled({
					workspaceId: run.workspaceId,
					...(yield* listingOf(run)),
					chatId: run.chatId,
				}),
			]);
		});

	const cancelQueued = (automationIds: string[], now: Date) =>
		Effect.gen(function* () {
			if (automationIds.length === 0) return;
			const cancelled = yield* query((db) =>
				db
					.update(automationRun)
					.set({ state: "cancelled", finishedAt: now })
					.where(
						and(
							inArray(automationRun.automationId, automationIds),
							eq(automationRun.state, "queued"),
						),
					)
					.returning(),
			);
			for (const run of cancelled) {
				yield* announceEnded(run);
				yield* runs.settled({ automationId: run.automationId, runId: run.id });
			}
		});

	const projectAutomations = (workspaceId: string, projectId: string) =>
		and(eq(automation.workspaceId, workspaceId), eq(automation.projectId, projectId));

	return Service.of({
		pauseProject: (workspaceId, projectId) =>
			operation(
				"pauseProject",
				Effect.gen(function* () {
					yield* Transaction;
					const affected = yield* query((db) =>
						db
							.select({ id: automation.id })
							.from(automation)
							.where(and(projectAutomations(workspaceId, projectId), isNull(automation.deletedAt)))
							.orderBy(asc(automation.id)),
					);
					const ids = affected.map(({ id }) => id);
					if (ids.length === 0) return;
					yield* Effect.forEach(ids, lockTriggers, { discard: true });
					yield* query((db) =>
						db
							.update(automation)
							.set({
								state: "paused",
								pausedAfterFailuresAt: null,
								pauseAfterFailuresPendingAt: null,
							})
							.where(inArray(automation.id, ids)),
					);
					yield* query((db) =>
						db
							.update(automationTrigger)
							.set({ nextScheduledAt: null })
							.where(inArray(automationTrigger.automationId, ids)),
					);
				}),
			),

		cancelProjectRuns: (workspaceId, projectId) =>
			operation(
				"cancelProjectRuns",
				Effect.gen(function* () {
					yield* Transaction;
					const affected = yield* query((db) =>
						db
							.select({ id: automation.id })
							.from(automation)
							.where(projectAutomations(workspaceId, projectId)),
					);
					const ids = affected.map(({ id }) => id);
					if (ids.length === 0) return;
					yield* cancelQueued(ids, yield* DateTime.nowAsDate);
					yield* query((db) =>
						db
							.update(automationRun)
							.set({ pendingTerminalState: "cancelled" })
							.where(
								and(
									inArray(automationRun.automationId, ids),
									eq(automationRun.state, "running"),
									isNull(automationRun.pendingTerminalState),
								),
							),
					);
				}),
			),

		resumeAfterFailures: (automationId) =>
			operation(
				"resumeAfterFailures",
				Effect.map(
					query((db) =>
						db
							.update(automation)
							.set({
								state: "enabled",
								pausedAfterFailuresAt: null,
								pauseAfterFailuresPendingAt: null,
							})
							.where(
								and(
									eq(automation.id, automationId),
									or(
										isNotNull(automation.pausedAfterFailuresAt),
										isNotNull(automation.pauseAfterFailuresPendingAt),
									),
									isNull(automation.deletedAt),
								),
							)
							.returning({ id: automation.id }),
					),
					(resumed) => resumed.length > 0,
				),
			),

		create: (definition) =>
			operation(
				"create",
				queryCatching(
					(db) => db.insert(automation).values(definition).returning(),
					(rejection) => (isUniqueViolation(rejection) ? new AutomationNameTaken() : undefined),
				).pipe(Effect.flatMap(writtenRow("automation"))),
			),

		update: (scope, definition) =>
			operation(
				"update",
				Effect.map(
					queryCatching(
						(db) =>
							db
								.update(automation)
								.set({
									...definition,
									...(definition.pausedAfterFailuresAt === null && {
										pauseAfterFailuresPendingAt: null,
									}),
								})
								.where(inScope(scope))
								.returning(),
						(rejection) => (isUniqueViolation(rejection) ? new AutomationNameTaken() : undefined),
					),
					([row]) => row,
				),
			),

		remove: (scope) =>
			operation(
				"remove",
				transaction(
					Effect.gen(function* () {
						const now = yield* DateTime.nowAsDate;
						const [removed] = yield* query((db) =>
							db
								.update(automation)
								.set({ deletedAt: now, state: "paused", pauseAfterFailuresPendingAt: null })
								.where(inScope(scope))
								.returning({ id: automation.id }),
						);
						if (!removed) return false;
						yield* query((db) =>
							db
								.update(automationTrigger)
								.set({ nextScheduledAt: null })
								.where(eq(automationTrigger.automationId, removed.id)),
						);
						yield* cancelQueued([removed.id], now);
						return true;
					}),
				),
			),

		addTriggers: (scope, triggers) =>
			operation(
				"addTriggers",
				triggers.length === 0
					? Effect.succeed([])
					: query((db) =>
							db
								.insert(automationTrigger)
								.values(
									triggers.map((values) => ({
										...values,
										workspaceId: scope.workspaceId,
										automationId: scope.automationId,
									})),
								)
								.returning(),
						),
			),

		updateTrigger: (scope, triggerId, values) =>
			operation(
				"updateTrigger",
				Effect.map(
					query((db) =>
						db
							.update(automationTrigger)
							.set(values)
							.where(ofAutomation(scope, triggerId))
							.returning(),
					),
					([row]) => row,
				),
			),

		removeTrigger: (scope, triggerId) =>
			operation(
				"removeTrigger",
				Effect.map(
					query((db) =>
						db
							.delete(automationTrigger)
							.where(ofAutomation(scope, triggerId))
							.returning({ id: automationTrigger.id }),
					),
					(rows) => rows.length > 0,
				),
			),

		replaceWebhookSecret: (scope, triggerId, encrypted) =>
			operation(
				"replaceWebhookSecret",
				Effect.map(
					query((db) =>
						db
							.update(automationTrigger)
							.set({ secretEncrypted: encrypted })
							.where(and(ofAutomation(scope, triggerId), eq(automationTrigger.kind, "webhook")))
							.returning({ id: automationTrigger.id }),
					),
					(rows) => rows.length > 0,
				),
			),

		lockDueRoutine: (now, scope, triggerId) =>
			operation(
				"lockDueRoutine",
				Effect.map(
					query((db) =>
						db
							.select({ trigger: automationTrigger })
							.from(automationTrigger)
							.innerJoin(automation, eq(automation.id, automationTrigger.automationId))
							.where(and(inScope(scope), eq(automationTrigger.id, triggerId), routineDueAt(now)))
							.for("update", { of: [automation, automationTrigger] }),
					),
					([due]) => due?.trigger,
				),
			),

		pauseAfterFailures: (proof) =>
			operation(
				"pauseAfterFailures",
				transaction(
					Effect.gen(function* () {
						const automationId = proof.id.value;
						yield* lockTriggers(automationId);
						const [paused] = yield* query((db) =>
							db
								.update(automation)
								.set({
									state: "paused",
									pausedAfterFailuresAt: sql`${automation.pauseAfterFailuresPendingAt}`,
									pauseAfterFailuresPendingAt: null,
								})
								.where(
									and(
										eq(automation.id, automationId),
										eq(automation.workspaceId, proof.workspace),
										eq(automation.projectId, proof.work.project),
										pendingPause,
									),
								)
								.returning({ id: automation.id }),
						);
						if (!paused) return;
						yield* query((db) =>
							db
								.update(automationTrigger)
								.set({ nextScheduledAt: null })
								.where(eq(automationTrigger.automationId, automationId)),
						);
					}),
				),
			),

		scheduleNext: (next) =>
			operation(
				"scheduleNext",
				Effect.forEach(
					next,
					({ triggerId, at }) =>
						query((db) =>
							db
								.update(automationTrigger)
								.set({ nextScheduledAt: at })
								.where(eq(automationTrigger.id, triggerId)),
						),
					{ discard: true },
				),
			),

		accept: (run) =>
			operation(
				"accept",
				transaction(
					Effect.gen(function* () {
						const accepted = yield* query((db) =>
							db.insert(automationRun).values(run).returning(),
						).pipe(Effect.flatMap(writtenRow("run")));
						yield* emit([
							ChatEvent.RunAccepted({
								workspaceId: accepted.workspaceId,
								...(yield* listingOf(accepted)),
								chatId: accepted.chatId,
							}),
						]);
						return accepted;
					}),
				),
			),

		start: (runId) =>
			operation(
				"start",
				transaction(
					Effect.gen(function* () {
						const [place] = yield* query((db) =>
							db
								.select({ workspaceId: automation.workspaceId, projectId: automation.projectId })
								.from(automationRun)
								.innerJoin(automation, eq(automation.id, automationRun.automationId))
								.where(eq(automationRun.id, runId)),
						);
						if (!place || (yield* lockProjectArchiveStatus(place.workspaceId, place.projectId)))
							return;
						yield* lockAutomationSettlement(runId);
						const [execution] = yield* query((db) =>
							db
								.select()
								.from(automationRun)
								.where(eq(automationRun.id, runId))
								.limit(1)
								.for("update"),
						);
						if (execution?.state === "running") return execution;
						if (execution?.state !== "queued") return undefined;
						const startedAt = yield* DateTime.nowAsDate;
						return yield* query((db) =>
							db
								.update(automationRun)
								.set({ state: "running", startedAt })
								.where(eq(automationRun.id, runId))
								.returning(),
						).pipe(Effect.flatMap(writtenRow("run")));
					}),
				),
			),

		recordEnding: (runId, ending) =>
			operation(
				"recordEnding",
				Effect.gen(function* () {
					const running = and(eq(automationRun.id, runId), eq(automationRun.state, "running"));
					const [run] = yield* query((db) =>
						db.select().from(automationRun).where(running).limit(1).for("update"),
					);
					if (!run) return false;
					const was = endingOf(run);
					const merged = endingAfter(was, ending);
					if (merged === was) return false;
					yield* query((db) =>
						db
							.update(automationRun)
							.set({
								pendingTerminalState: merged?.state ?? null,
								pendingTerminalError: merged?.state === "failed" ? merged.error : null,
							})
							.where(running),
					);
					return was === undefined;
				}),
			),

		settle: (runId, settled) => operation("settle", finishRun(runId, settled, false)),
		fail: (runId, userMessage) =>
			operation(
				"fail",
				Effect.asVoid(finishRun(runId, { state: "failed", error: userMessage }, true)),
			),
	});
});

export const layer = processLayer(Layer.effect(Service, make));

/**
 * lockRunForSettlement takes the workspace share and run settlement lock,
 * then locks the automation before settlement can lock any of its runs.
 * Archiving also takes the workspace and automation locks before touching runs.
 */
export const lockRunForSettlement = (runId: string) =>
	Effect.gen(function* () {
		const [place] = yield* query((db) =>
			db
				.select({
					id: automation.id,
					workspaceId: automation.workspaceId,
					projectId: automation.projectId,
				})
				.from(automationRun)
				.innerJoin(automation, eq(automation.id, automationRun.automationId))
				.where(eq(automationRun.id, runId)),
		);
		if (!place) return;
		const archived = yield* lockProjectArchiveStatus(place.workspaceId, place.projectId);
		yield* lockAutomationSettlement(runId);
		yield* query((db) =>
			db
				.select({ id: automation.id })
				.from(automation)
				.where(eq(automation.id, place.id))
				.for("no key update"),
		);
		return { archived };
	});

/** What an automation is: its name, what it tells the bot, and whether it runs. */
export type Definition = Pick<schema.AutomationRow, "name" | "instructions" | "state">;

/** What one of an automation's triggers is, and what it keeps beside that: a webhook's secret, a routine's next time. */
export type TriggerValues = Pick<
	schema.AutomationTriggerRow,
	"settings" | "secretEncrypted" | "nextScheduledAt"
>;

/** The trigger `triggerId`, when it is one of the automation `scope` names, which hasn't been removed. */
const ofAutomation = (scope: Scope, triggerId: string) =>
	and(
		eq(automationTrigger.id, triggerId),
		eq(automationTrigger.automationId, scope.automationId),
		eq(automationTrigger.workspaceId, scope.workspaceId),
		sql`exists (select 1 from ${automation} where ${inScope(scope)})`,
	);

const enabledAutomation = and(eq(automation.state, "enabled"), isNull(automation.deletedAt));
const pendingPause = and(enabledAutomation, isNotNull(automation.pauseAfterFailuresPendingAt));

const latestRunsFailed = (automationId: string) => sql`(
	select count(*) from (
		select ${automationRun.state} as state from ${automationRun}
		where ${automationRun.automationId} = ${automationId}
			and ${automationRun.finishedAt} is not null
		order by ${automationRun.acceptedAt} desc, ${automationRun.id} desc
		limit ${FAILURES_THAT_PAUSE}
	) as latest
	where latest.state = 'failed'
) = ${FAILURES_THAT_PAUSE}`;

const routineDueAt = (now: Date) =>
	and(
		enabledAutomation,
		isNull(automation.pauseAfterFailuresPendingAt),
		eq(automationTrigger.kind, "routine"),
		lte(automationTrigger.nextScheduledAt, now),
	);

export const nextDueRoutine = (now: Date, excluded: readonly string[]) =>
	query((db) =>
		db
			.select({ id: automationTrigger.id })
			.from(automationTrigger)
			.innerJoin(automation, eq(automation.id, automationTrigger.automationId))
			.where(
				and(
					routineDueAt(now),
					excluded.length ? notInArray(automationTrigger.id, [...excluded]) : undefined,
				),
			)
			.orderBy(asc(automationTrigger.nextScheduledAt), asc(automationTrigger.id))
			.limit(1),
	);

export const dueRoutine = (now: Date, id: string) =>
	query((db) =>
		db
			.select({
				workspace: automation.workspaceId,
				project: automation.projectId,
				automation: automation.id,
			})
			.from(automationTrigger)
			.innerJoin(automation, eq(automation.id, automationTrigger.automationId))
			.where(and(eq(automationTrigger.id, id), routineDueAt(now))),
	);

export const pendingPauseIds = query((db) =>
	db.select({ id: automation.id }).from(automation).where(pendingPause),
);

export const pauseDue = (id: string) =>
	query((db) =>
		db
			.select({ workspace: automation.workspaceId, project: automation.projectId })
			.from(automation)
			.where(and(eq(automation.id, id), pendingPause)),
	);

/** Failed runs in a row after which an automation pauses itself. */
const FAILURES_THAT_PAUSE = 2;

/** How a run's work ended. */
export type Settled = Turns.Ended | { readonly state: "completed" };

/**
 * endingAfter returns how a run ends once `outcome` is added to `ending`, how
 * it was already ending. A failure stands over a cancellation.
 */
export function endingAfter(
	ending: Turns.Ended | undefined,
	outcome: Turns.Ended | undefined,
): Turns.Ended | undefined {
	if (!outcome || ending?.state === "failed") return ending;
	if (outcome.state === "cancelled" && ending?.state === "cancelled") return ending;
	return outcome;
}

/** How the run is already ending, if something has started ending it. */
export function endingOf(run: schema.RunRow): Turns.Ended | undefined {
	if (run.pendingTerminalState === "cancelled") return { state: "cancelled" };
	if (run.pendingTerminalState === "failed" && run.pendingTerminalError !== null) {
		return { state: "failed", error: run.pendingTerminalError };
	}
	return undefined;
}

/**
 * Pauses the departing member's personal bots' automations, their Personal
 * Assistants' included, clearing their failure pauses and routine times.
 */
export const pauseDepartingMembersAutomations = (departing: {
	workspaceId: string;
	memberId: string;
}) =>
	Effect.gen(function* () {
		yield* Transaction;
		const affected = yield* query((db) =>
			db
				.select({ id: automation.id })
				.from(automation)
				.innerJoin(
					project,
					and(
						eq(project.id, automation.projectId),
						eq(project.workspaceId, automation.workspaceId),
					),
				)
				.innerJoin(
					bot,
					and(eq(bot.id, project.defaultOfBotId), eq(bot.workspaceId, project.workspaceId)),
				)
				.where(
					and(
						eq(automation.workspaceId, departing.workspaceId),
						eq(bot.createdById, departing.memberId),
						eq(bot.visibility, "personal"),
						isNull(automation.deletedAt),
					),
				)
				.orderBy(asc(automation.id)),
		);
		if (affected.length === 0) return;
		const automationIds = affected.map(({ id }) => id);
		// The scheduler takes the automation's trigger lock before locking its rows.
		yield* Effect.forEach(automationIds, lockTriggers, { discard: true });
		const paused = yield* query((db) =>
			db
				.update(automation)
				.set({ state: "paused", pausedAfterFailuresAt: null, pauseAfterFailuresPendingAt: null })
				.where(
					and(
						eq(automation.workspaceId, departing.workspaceId),
						inArray(automation.id, automationIds),
						isNull(automation.deletedAt),
						or(
							eq(automation.state, "enabled"),
							isNotNull(automation.pausedAfterFailuresAt),
							isNotNull(automation.pauseAfterFailuresPendingAt),
						),
					),
				)
				.returning({ id: automation.id }),
		);
		if (paused.length === 0) return;
		yield* query((db) =>
			db
				.update(automationTrigger)
				.set({ nextScheduledAt: null })
				.where(
					inArray(
						automationTrigger.automationId,
						paused.map(({ id }) => id),
					),
				),
		);
	});

/**
 * What a migration writes as the secret of a webhook trigger whose secret it
 * couldn't keep (see "Fresh start requirements" in
 * `20261125093952_bots_projects_and_chats`): no key opens
 * it, so the trigger refuses every caller, and it is never null, which would
 * let anyone in.
 */
export const UNSEALED_SECRET = "unsealed";

/**
 * Gives each webhook trigger a migration left with {@link UNSEALED_SECRET} a random
 * secret sealed under the server's own key, which nobody knows, so its
 * secret can be shown and replaced like any other. It refuses every caller
 * until someone gives it a new secret.
 */
export const sealUnsealedWebhookSecrets = (secrets: Secrets.Interface) =>
	Effect.gen(function* () {
		const unsealed = yield* query((db) =>
			db
				.select({ id: automationTrigger.id })
				.from(automationTrigger)
				.where(eq(automationTrigger.secretEncrypted, UNSEALED_SECRET)),
		);
		for (const { id } of unsealed) {
			yield* query((db) =>
				db
					.update(automationTrigger)
					.set({ secretEncrypted: secrets.encrypt(randomBytes(32).toString("base64url")) })
					.where(
						and(
							eq(automationTrigger.id, id),
							eq(automationTrigger.secretEncrypted, UNSEALED_SECRET),
						),
					),
			);
		}
	}).pipe(Effect.orDie);
