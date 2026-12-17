export * as Scheduler from "./scheduler.ts";

import { SystemWorkAuthentication } from "@sugabots/core/authentication/system-work";
import { Database } from "@sugabots/core/database/database";
import type { Call } from "@sugabots/core/operations/operation";
import { Operations } from "@sugabots/core/operations/registry";
import { processLayer, Tier } from "@sugabots/core/tiers";
import { Cause, Clock, Context, Duration, Effect, Layer, Option, Semaphore } from "effect";
import * as Deadlines from "./deadlines.ts";

/**
 * The work Sugabots does on its own when it falls due: running routines,
 * withdrawing expired approvals, putting idle computers to sleep, pausing
 * automations whose runs keep failing, uninstalling GitHub apps and finishing
 * deletions. It does not keep time itself: its host runs `sweep` when
 * `nextDeadline` comes, such as from a Durable Object alarm.
 */
export interface Interface {
	/**
	 * Does, once, every item of scheduled work that is due, as its operation
	 * authorized by `SystemWorkAuthentication`, and returns `nextDeadline` as it
	 * stands afterwards. Never fails: an item that fails is logged and tried
	 * again after a backoff. A call while a sweep runs waits for it to end.
	 */
	readonly sweep: Effect.Effect<Option.Option<Date>>;
	/**
	 * When `sweep` must next run: the earliest time stored work falls due or a
	 * failed item's backoff ends, but never sooner than a second from now. None
	 * when nothing is scheduled.
	 */
	readonly nextDeadline: Effect.Effect<Option.Option<Date>>;
}

export class Service extends Context.Service<Service, Interface>()("@sugabots/server/Scheduler") {
	declare readonly [Tier]: "process";
}

export const make = Effect.gen(function* () {
	const authenticate = yield* SystemWorkAuthentication.Service;
	const operations = yield* Operations.Service;
	const database = yield* Database;
	const sweeping = yield* Semaphore.make(1);

	const routineRetries: Retries = new Map();
	const runDueRoutines = Effect.gen(function* () {
		const now = yield* Clock.currentTimeMillis;
		for (const [triggerId, retry] of routineRetries) {
			if (retry.nextAtMs <= now) routineRetries.delete(triggerId);
		}
		const ran = new Set<string>();
		while (true) {
			const triggerId = yield* authenticate.nextDueRoutineId([...routineRetries.keys()]);
			if (!triggerId) return;
			// Still due after running: leave it for its retry so the sweep ends.
			const stillDue = ran.has(triggerId);
			const result = stillDue ? "retry" : yield* runRoutine(triggerId);
			ran.add(triggerId);
			if (result === "retry") {
				const triedAt = yield* Clock.currentTimeMillis;
				routineRetries.set(triggerId, {
					nextAtMs: triedAt + ROUTINE_RETRY_MS,
					delayMs: ROUTINE_RETRY_MS,
				});
			}
		}
	});
	const runRoutine = (triggerId: string) =>
		authenticate.dueRoutine(triggerId).pipe(
			Effect.flatMap((principal) =>
				operations["automations.runDueRoutine"](principal, { triggerId }, REQUEST),
			),
			Effect.map((accepted) => (accepted === undefined ? ("retry" as const) : ("ran" as const))),
			Effect.catchTag("StoredWorkGone", () => Effect.succeed("retry" as const)),
			Effect.catchCause((cause) =>
				Cause.hasInterrupts(cause)
					? Effect.interrupt
					: Effect.logError("Running a due routine failed", { triggerId, cause }).pipe(
							Effect.as("retry" as const),
						),
			),
		);

	const approvalRetries: Retries = new Map();
	const expireApprovals = sweepItems({
		dueItems: authenticate.expiredApprovalIds,
		retries: approvalRetries,
		key: (id) => id,
		work: (approvalId, call) =>
			authenticate.approvalExpiry(approvalId).pipe(
				Effect.flatMap((principal) =>
					operations["approvals.expire"](principal, { approvalId }, call),
				),
				Effect.catchTag("StoredWorkGone", () => Effect.void),
			),
		failureMessage: "Withdrawing an expired approval failed",
		idField: "approvalId",
	});

	const computerRetries: Retries = new Map();
	const sleepIdleComputers = sweepItems({
		dueItems: authenticate.idleComputerIds,
		retries: computerRetries,
		key: (id) => id,
		work: (computerId, call) =>
			authenticate.computerSleep(computerId).pipe(
				Effect.flatMap((principal) =>
					operations["projectComputer.sleepIfIdle"](principal, { computerId }, call),
				),
				Effect.catchTag("StoredWorkGone", () => Effect.void),
			),
		failureMessage: "Putting an idle computer to sleep failed",
		idField: "computerId",
	});

	const pauseRetries: Retries = new Map();
	const pauseFailingAutomations = sweepItems({
		dueItems: authenticate.pendingPauseIds,
		retries: pauseRetries,
		key: (id) => id,
		work: (automationId, call) =>
			authenticate.pauseAfterFailures(automationId).pipe(
				Effect.flatMap((principal) =>
					operations["automations.pauseAfterFailures"](principal, { automationId }, call),
				),
				Effect.catchTag("StoredWorkGone", () => Effect.void),
			),
		failureMessage: "Pausing an automation after failures failed",
		idField: "automationId",
	});

	const uninstallGitHubApps = Effect.gen(function* () {
		for (const uninstallId of yield* authenticate.dueGitHubUninstallIds) {
			yield* authenticate.gitHubUninstall(uninstallId).pipe(
				Effect.flatMap((principal) =>
					operations["gitHubConnectors.uninstall"](principal, { uninstallId }, REQUEST),
				),
				Effect.catchTag("StoredWorkGone", () => Effect.void),
				Effect.catchCause((cause) =>
					Cause.hasInterrupts(cause)
						? Effect.interrupt
						: Effect.logError("GitHub uninstall failed", { uninstallId, cause }),
				),
			);
		}
	});

	const deletionRetries: Retries = new Map();
	const finishDeletions = sweepItems({
		dueItems: authenticate.pendingDeletions,
		retries: deletionRetries,
		key: ({ kind, id }) => `${kind}:${id}`,
		work: (target, call) =>
			authenticate.deletion(target).pipe(
				Effect.flatMap((principal) =>
					operations["deletions.finish"](principal, { id: target.id }, call),
				),
				Effect.timeout(DELETION_TIMEOUT),
				Effect.catchTag("StoredWorkGone", () => Effect.void),
			),
		failureMessage: "Finishing a deletion failed",
		idField: "target",
		concurrency: DELETION_CONCURRENCY,
		retryDelayMs: (previous) =>
			previous === undefined
				? FIRST_DELETION_RETRY_MS
				: Math.min(previous * 2, MAX_DELETION_RETRY_MS),
	});

	const kinds: readonly ScheduledKind[] = [
		{ name: "routines", run: runDueRoutines, retries: routineRetries, due: Deadlines.routines },
		{ name: "approvals", run: expireApprovals, retries: approvalRetries, due: Deadlines.approvals },
		{
			name: "idle computers",
			run: sleepIdleComputers,
			retries: computerRetries,
			due: Deadlines.idleComputers,
		},
		{
			name: "automation pauses",
			run: pauseFailingAutomations,
			retries: pauseRetries,
			due: Deadlines.pendingPauses,
		},
		{
			name: "GitHub uninstalls",
			run: uninstallGitHubApps,
			retries: new Map(),
			due: Deadlines.gitHubUninstalls,
		},
		{
			name: "deletions",
			run: finishDeletions,
			retries: deletionRetries,
			due: Deadlines.pendingDeletions,
		},
	];

	const nextDeadline = Effect.gen(function* () {
		const deadlines = yield* Effect.forEach(kinds, ({ retries, due }) =>
			Effect.map(due(retries.size + 1), (items) => earliestDue(items, retries)),
		);
		const earliest = Math.min(...deadlines);
		if (earliest === Number.POSITIVE_INFINITY) return Option.none();
		const soonest = (yield* Clock.currentTimeMillis) + Duration.toMillis(SHORTEST_DEADLINE);
		return Option.some(new Date(Math.max(earliest, soonest)));
	}).pipe(Effect.provideService(Database, database), Effect.withSpan("Scheduler.nextDeadline"));

	const sweep = Effect.forEach(
		kinds,
		({ name, run }) =>
			run.pipe(
				Effect.catchCause((cause) =>
					Cause.hasInterrupts(cause)
						? Effect.interrupt
						: Effect.logError("Scheduled work failed", { kind: name, cause }),
				),
			),
		{ concurrency: "unbounded", discard: true },
	).pipe(Effect.withTracerEnabled(false), sweeping.withPermits(1), Effect.andThen(nextDeadline));

	return Service.of({ sweep, nextDeadline });
});

export const layerNoDeps = processLayer(Layer.effect(Service, make));

export const layer = layerNoDeps.pipe(Layer.provide(SystemWorkAuthentication.layer));

/** Scheduled work runs as a request of its own, with no caller to answer. */
const REQUEST: Call = { kind: "request" };
const ROUTINE_RETRY_MS = Duration.toMillis(Duration.seconds(15));
const SWEEP_ITEM_BACKOFF_MS = Duration.toMillis(Duration.minutes(5));
const DELETION_CONCURRENCY = 4;
const DELETION_TIMEOUT = Duration.seconds(45);
const FIRST_DELETION_RETRY_MS = Duration.toMillis(Duration.minutes(2));
const MAX_DELETION_RETRY_MS = Duration.toMillis(Duration.minutes(15));
/** Keeps work that stays due, such as an item failing without backoff, from waking the host back to back. */
const SHORTEST_DEADLINE = Duration.seconds(1);

/** When a failed item is tried again, and the wait that set it. */
interface SweepRetry {
	readonly nextAtMs: number;
	readonly delayMs: number;
}

/** The items of one kind that failed and are waiting out their backoff, by key. */
type Retries = Map<string, SweepRetry>;

interface ScheduledKind {
	readonly name: string;
	readonly run: Effect.Effect<void, unknown>;
	readonly retries: Retries;
	/** The kind's stored work, earliest first, at most `limit` items. */
	readonly due: (limit: number) => Effect.Effect<readonly Deadlines.DueItem[], never, Database>;
}

/**
 * The earliest time, in epoch milliseconds, `items` or `retries` need a sweep:
 * the first item not backing off, or the soonest backoff to end. Infinity for none.
 */
function earliestDue(items: readonly Deadlines.DueItem[], retries: Retries): number {
	const firstFree = items.find(({ key }) => !retries.has(key));
	return Math.min(
		firstFree?.dueAtMs ?? Number.POSITIVE_INFINITY,
		...[...retries.values()].map(({ nextAtMs }) => nextAtMs),
	);
}

/**
 * Attempts each due item whose backoff, if it has one, has ended. An item that
 * succeeds loses its backoff; one that fails is logged and backs off for
 * `retryDelayMs` of its previous wait. Items no longer due lose their backoff.
 */
function sweepItems<Item, E>(options: {
	readonly dueItems: Effect.Effect<readonly Item[]>;
	readonly retries: Retries;
	readonly key: (item: Item) => string;
	readonly work: (item: Item, call: Call) => Effect.Effect<void, E>;
	readonly failureMessage: string;
	readonly idField: string;
	readonly concurrency?: number;
	readonly retryDelayMs?: (previousDelayMs: number | undefined) => number;
}): Effect.Effect<void> {
	const { retries } = options;
	const retryDelayMs = options.retryDelayMs ?? (() => SWEEP_ITEM_BACKOFF_MS);
	return Effect.gen(function* () {
		const due = new Map((yield* options.dueItems).map((item) => [options.key(item), item]));
		for (const id of retries.keys()) {
			if (!due.has(id)) retries.delete(id);
		}
		const now = yield* Clock.currentTimeMillis;
		const ready = [...due].filter(([id]) => (retries.get(id)?.nextAtMs ?? now) <= now);
		yield* Effect.forEach(
			ready,
			([id, item]) =>
				options.work(item, REQUEST).pipe(
					Effect.andThen(Effect.sync(() => retries.delete(id))),
					Effect.catchCause((cause) =>
						Effect.gen(function* () {
							if (Cause.hasInterrupts(cause)) return yield* Effect.interrupt;
							const delayMs = retryDelayMs(retries.get(id)?.delayMs);
							yield* Effect.logError(options.failureMessage, {
								[options.idField]: id,
								cause,
								retryInMs: delayMs,
							});
							retries.set(id, { nextAtMs: (yield* Clock.currentTimeMillis) + delayMs, delayMs });
						}),
					),
				),
			{ concurrency: options.concurrency ?? 1, discard: true },
		);
	});
}
