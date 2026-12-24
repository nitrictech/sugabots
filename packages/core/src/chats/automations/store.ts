export { AutomationNameTaken } from "@sugabots/contracts/errors/automations";
export * as AutomationStore from "./store.ts";

import type { AutomationProjectAccess } from "@sugabots/contracts";
import { AutomationNameTaken } from "@sugabots/contracts/errors/automations";
import { ResourceHidden } from "@sugabots/contracts/errors/proofs";
import type { UserText } from "@sugabots/errors";
import {
	and,
	asc,
	eq,
	inArray,
	isNotNull,
	isNull,
	lte,
	notInArray,
	or,
	type SQL,
	sql,
} from "drizzle-orm";
import { Context, DateTime, Effect, Layer } from "effect";
import { reachesProjectFor } from "../../authorization/access.ts";
import {
	beforeCommit,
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
	chat as schemaChat,
} from "../../database/schema.ts";
import type { DoesStoredWork } from "../../proofs/does-stored-work.ts";
import type { ReachesProjectAutomation } from "../../proofs/reaches-project-automation.ts";
import type { SignedInUser } from "../../proofs/signed-in-user.ts";
import type { HoldsWorkspaceLock } from "../../proofs/workspace-lock.ts";
import { processLayer, Tier } from "../../tiers.ts";
import { nextPrivateAccess } from "../../workspaces/projects/direct-chat-access.ts";
import { ChatEvents } from "../chat-events.ts";
import { ChatEvent } from "../events.ts";
import type { Turns } from "../turns/turns.ts";
import { inScope, lockTriggers, type Scope } from "./automation.ts";
import { AutomationRuns } from "./runs.ts";

/**
 * The only writer of `automation`, `automation_trigger` and `run`:
 * what a project bot does on its own, what starts it, and each run of it.
 *
 * A removed automation keeps its row, so its runs keep their history, and is
 * invisible to every command. A run is `queued` until its workflow starts
 * it, `running` until settlement records how it ended, and may be ending
 * meanwhile (`pending_terminal_state`) once something started ending it.
 * Accepting a run and ending one are announced.
 */
export interface Interface {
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
	/** Mark the automation deleted and clear its schedule in the transaction stopping its runs. */
	readonly remove: (scope: Scope) => Effect.Effect<boolean, never, Transaction>;
	/** Cancel queued runs and return the active runs whose turns must stop. */
	readonly beginStopping: (
		workspaceId: string,
		target: StopTarget,
	) => Effect.Effect<readonly Pick<schema.RunRow, "id" | "chatId">[], never, Transaction>;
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
	 * Records how a running run ended, and announces it. `false` when the run
	 * was not running. A failure queues a pause for its automation when it is the
	 * `FAILURES_THAT_PAUSE`th in a row.
	 */
	readonly settle: (runId: string, settled: Settled) => Effect.Effect<boolean>;
	/**
	 * Records a run that has not ended as failed, telling members
	 * `userMessage`, and announces it, queuing a pause as `settle` does.
	 * Does nothing once the run has ended.
	 */
	readonly fail: (runId: string, userMessage: UserText) => Effect.Effect<void>;
	/**
	 * Marks the run's `chat` resolved, or reopens it, and announces it to the
	 * chat and its project's runs when that changed it. Any other chat is left
	 * as it is.
	 */
	readonly setResolved: (
		chat: Pick<schema.PlacedChatRow, "id" | "projectId">,
		resolved: boolean,
	) => Effect.Effect<void>;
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

	return Service.of({
		beginStopping: (workspaceId, target) =>
			operation(
				"beginStopping",
				Effect.gen(function* () {
					const affected = and(
						eq(automationRun.workspaceId, workspaceId),
						"botId" in target
							? eq(automationRun.botId, target.botId)
							: inArray(automationRun.automationId, target.automationIds),
					);
					const cancelled = yield* query((db) =>
						db
							.update(automationRun)
							.set({ state: "cancelled", finishedAt: sql`now()` })
							.where(and(affected, eq(automationRun.state, "queued")))
							.returning(),
					);
					for (const run of cancelled) {
						yield* announceEnded(run);
						yield* runs.settled({ automationId: run.automationId, runId: run.id });
					}
					return yield* query((db) =>
						db
							.select({ id: automationRun.id, chatId: automationRun.chatId })
							.from(automationRun)
							.where(and(affected, eq(automationRun.state, "running")))
							.orderBy(asc(automationRun.id)),
					);
				}),
			),
		setResolved: (chat, resolved) =>
			operation(
				"setResolved",
				transaction(
					Effect.gen(function* () {
						// Locked as posting locks it, before its resolution is read, so
						// a post waits for this change rather than reopening from what
						// was committed before it.
						yield* query((db) =>
							db
								.select({ id: schemaChat.id })
								.from(schemaChat)
								.where(eq(schemaChat.id, chat.id))
								.for("no key update"),
						);
						const [changed] = yield* query((db) =>
							db
								.update(automationRun)
								.set({ resolvedAt: resolved ? sql`now()` : null })
								.where(
									and(
										eq(automationRun.chatId, chat.id),
										resolved
											? isNull(automationRun.resolvedAt)
											: isNotNull(automationRun.resolvedAt),
									),
								)
								.returning(),
						);
						if (!changed) return;
						yield* emit([
							ChatEvent.ChatResolvedChanged({
								workspaceId: changed.workspaceId,
								chatId: chat.id,
								...(chat.projectId ? { runProjectId: chat.projectId } : {}),
							}),
						]);
					}),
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
					return true;
				}),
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
							.set({ migratedGitHubConnectorId: null, ...values })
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
							.set({ ...NO_WEBHOOK_SECRET, secretEncrypted: encrypted })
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

		settle: (runId, settled) =>
			operation(
				"settle",
				transaction(
					Effect.gen(function* () {
						const finishedAt = yield* DateTime.nowAsDate;
						const [recorded] = yield* query((db) =>
							db
								.update(automationRun)
								.set({
									state: settled.state,
									error: settled.state === "failed" ? settled.error : null,
									finishedAt,
									pendingTerminalState: null,
									pendingTerminalError: null,
								})
								// A concurrent cancellation schedules its own settlement after commit.
								.where(
									and(
										eq(automationRun.id, runId),
										eq(automationRun.state, "running"),
										settled.state === "completed"
											? isNull(automationRun.pendingTerminalState)
											: undefined,
									),
								)
								.returning(),
						);
						if (!recorded) return false;
						yield* announceEnded(recorded);
						if (recorded.state === "failed") yield* queuePauseAfterFailures(recorded.automationId);
						return true;
					}),
				),
			),

		fail: (runId, userMessage) =>
			operation(
				"fail",
				transaction(
					Effect.gen(function* () {
						const finishedAt = yield* DateTime.nowAsDate;
						const [failed] = yield* query((db) =>
							db
								.update(automationRun)
								.set({
									state: "failed",
									error: userMessage,
									finishedAt,
									pendingTerminalState: null,
									pendingTerminalError: null,
								})
								.where(
									and(
										eq(automationRun.id, runId),
										inArray(automationRun.state, ["queued", "running"]),
									),
								)
								.returning(),
						);
						if (!failed) return;
						yield* announceEnded(failed);
						yield* queuePauseAfterFailures(failed.automationId);
					}),
				),
			),
	});
});

export const layer = processLayer(Layer.effect(Service, make));

export type Definition = Pick<
	schema.AutomationRow,
	"name" | "instructions" | "targetBotId" | "state"
>;

export type WebhookSecretValues = Pick<
	schema.AutomationTriggerRow,
	"secretEncrypted" | "legacyBearerSecretDigest" | "secretRestrictedToAdmins"
>;

export const NO_WEBHOOK_SECRET = {
	secretEncrypted: null,
	legacyBearerSecretDigest: null,
	secretRestrictedToAdmins: null,
} as const satisfies WebhookSecretValues;

/** Trigger settings with the webhook's secret or the routine's next time. */
export type TriggerValues = Pick<schema.AutomationTriggerRow, "settings" | "nextScheduledAt"> &
	WebhookSecretValues &
	Partial<Pick<schema.AutomationTriggerRow, "migratedGitHubConnectorId">>;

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

/** A deleted bot stops everywhere. A departing member stops only their own private work. */
export type StopTarget = { readonly botId: string } | { readonly automationIds: string[] };

export const saveProjectAccess = <P, W, J, A>(
	lock: HoldsWorkspaceLock<P, W>,
	user: SignedInUser<NoInfer<P>>,
	reach: ReachesProjectAutomation<NoInfer<P>, J, A>,
	settings: AutomationProjectAccess,
) =>
	Effect.gen(function* () {
		const next = yield* nextPrivateAccess(lock, user, reach, settings);
		const ids = Object.keys(settings.projects);
		if (ids.length) {
			const joined = yield* query((db) =>
				db
					.select({ id: project.id })
					.from(project)
					.where(
						and(
							inArray(project.id, ids),
							eq(project.workspaceId, reach.workspace),
							isNull(project.defaultOfBotId),
							reachesProjectFor(project.id, user.userId),
						),
					),
			);
			if (joined.length !== ids.length) return yield* new ResourceHidden({ resource: "project" });
		}
		yield* query((db) =>
			db
				.update(automation)
				.set({ projectAccess: next })
				.where(eq(automation.id, reach.automation.value)),
		);
	});

export const pauseDepartingMembersAutomations = (departing: {
	workspaceId: string;
	memberId: string;
}) =>
	pausePrivateAutomations(
		and(
			eq(automation.workspaceId, departing.workspaceId),
			or(
				eq(project.personalMemberId, departing.memberId),
				and(eq(bot.createdById, departing.memberId), eq(bot.visibility, "personal")),
			),
		),
	);

export const pauseBotAutomations = (botId: string) =>
	pausePrivateAutomations(eq(project.defaultOfBotId, botId));

const pausePrivateAutomations = (where: SQL | undefined) =>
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
				// A removed automation can still have a run waiting for approval.
				.where(where)
				.orderBy(asc(automation.id)),
		);
		if (affected.length === 0) return [];
		const automationIds = affected.map(({ id }) => id);
		// The scheduler takes the automation's trigger lock before locking its rows.
		yield* Effect.forEach(automationIds, lockTriggers, { discard: true });
		// Failed runs lock the run before the automation. Keep triggers locked,
		// then pause after cancellation has taken the run locks, in the same transaction.
		yield* beforeCommit(pauseAutomations(automationIds));
		// Paused automations can still have manual runs.
		return automationIds;
	});

const pauseAutomations = (automationIds: string[]) =>
	Effect.gen(function* () {
		yield* query((db) =>
			db
				.update(automation)
				.set({ state: "paused", pausedAfterFailuresAt: null, pauseAfterFailuresPendingAt: null })
				.where(
					and(
						inArray(automation.id, automationIds),
						isNull(automation.deletedAt),
						or(
							eq(automation.state, "enabled"),
							isNotNull(automation.pausedAfterFailuresAt),
							isNotNull(automation.pauseAfterFailuresPendingAt),
						),
					),
				),
		);
		yield* query((db) =>
			db
				.update(automationTrigger)
				.set({ nextScheduledAt: null })
				.where(
					and(
						inArray(automationTrigger.automationId, automationIds),
						isNotNull(automationTrigger.nextScheduledAt),
					),
				),
		);
	});
