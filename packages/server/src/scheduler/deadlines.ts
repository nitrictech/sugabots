import { APPROVAL_LIFETIME_DAYS } from "@sugabots/contracts";
import { query } from "@sugabots/core/database/database";
import {
	automation,
	automationTrigger,
	computer,
	computerLease,
	gitHubUninstall,
	project,
	toolCall,
	turn,
	workspace,
} from "@sugabots/core/database/schema";
import { and, asc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { Duration, Effect } from "effect";

/**
 * When each kind of scheduled work next falls due. Each restates the due
 * condition of the query its sweep reads, so a change to one belongs in both:
 * routines and pauses in `AutomationStore`, approvals in `dueApprovals`, idle
 * computers in `idleComputerIds`, uninstalls in `GitHubUninstalls.dueIds` and
 * deletions in `SystemWorkAuthentication.pendingDeletions`.
 *
 * Each returns at most `limit` items, earliest first, so a caller that skips
 * `limit - 1` items it is backing off still sees the earliest other one.
 */

/** An item of scheduled work and the time, in epoch milliseconds, it falls due. */
export interface DueItem {
	readonly key: string;
	readonly dueAtMs: number;
}

const APPROVAL_LIFETIME_MS = Duration.toMillis(Duration.days(APPROVAL_LIFETIME_DAYS));
const IDLE_BEFORE_SLEEP_MS = Duration.toMillis(Duration.minutes(5));
const ALREADY_DUE_MS = 0;

const enabledAutomation = and(eq(automation.state, "enabled"), isNull(automation.deletedAt));

export const routines = (limit: number) =>
	query((db) =>
		db
			.select({ key: automationTrigger.id, dueAt: automationTrigger.nextScheduledAt })
			.from(automationTrigger)
			.innerJoin(automation, eq(automation.id, automationTrigger.automationId))
			.where(
				and(
					enabledAutomation,
					isNull(automation.pauseAfterFailuresPendingAt),
					eq(automationTrigger.kind, "routine"),
					isNotNull(automationTrigger.nextScheduledAt),
				),
			)
			.orderBy(asc(automationTrigger.nextScheduledAt), asc(automationTrigger.id))
			.limit(limit),
	).pipe(Effect.map((rows) => rows.flatMap(withDueDate)));

export const approvals = (limit: number) => {
	const askedAt = sql<number>`coalesce(${toolCall.approvalAskedAt}, ${toolCall.startedAt})`.mapWith(
		Number,
	);
	return query((db) =>
		db
			.select({ key: toolCall.approvalId, askedAt })
			.from(toolCall)
			.innerJoin(turn, eq(turn.id, toolCall.turnId))
			.where(
				and(
					eq(turn.status, "waiting"),
					isNull(turn.endRequested),
					eq(toolCall.approvalStatus, "pending"),
				),
			)
			.orderBy(askedAt, asc(toolCall.id))
			.limit(limit),
	).pipe(
		Effect.map((rows) =>
			rows.flatMap(({ key, askedAt }) =>
				key === null ? [] : [{ key, dueAtMs: askedAt + APPROVAL_LIFETIME_MS }],
			),
		),
	);
};

/**
 * An awake computer falls due once it has gone unused for the idle time and
 * its last lease has expired. Expired leases only lower the later of the two.
 */
export const idleComputers = (limit: number) => {
	const lastLeaseExpiry = sql`coalesce((
		select max(${computerLease.expiresAt}) from ${computerLease}
		where ${computerLease.computerId} = ${computer.id}
			and ${computerLease.providerComputerId} = ${computer.providerComputerId}
	), 0)`;
	// Idle is `last_used_at < now - idle`, strictly, so it falls due a millisecond later.
	const dueAt =
		sql<number>`max(${computer.lastUsedAt} + ${IDLE_BEFORE_SLEEP_MS + 1}, ${lastLeaseExpiry})`.mapWith(
			Number,
		);
	return query((db) =>
		db
			.select({ key: computer.id, dueAtMs: dueAt })
			.from(computer)
			.where(isNull(computer.sleptAt))
			.orderBy(dueAt, asc(computer.id))
			.limit(limit),
	);
};

export const pendingPauses = (limit: number) =>
	query((db) =>
		db
			.select({ key: automation.id })
			.from(automation)
			.where(and(enabledAutomation, isNotNull(automation.pauseAfterFailuresPendingAt)))
			.limit(limit),
	).pipe(Effect.map(alreadyDue));

export const gitHubUninstalls = (limit: number) =>
	query((db) =>
		db
			.select({ key: gitHubUninstall.id, dueAt: gitHubUninstall.nextAttemptAt })
			.from(gitHubUninstall)
			.orderBy(asc(gitHubUninstall.nextAttemptAt), asc(gitHubUninstall.id))
			.limit(limit),
	).pipe(Effect.map((rows) => rows.flatMap(withDueDate)));

/** Keys match the scheduler's deletion keys, `kind:id`. */
export const pendingDeletions = (limit: number) =>
	Effect.gen(function* () {
		const workspaces = yield* query((db) =>
			db
				.select({ id: workspace.id })
				.from(workspace)
				.where(eq(workspace.deleting, true))
				.limit(limit),
		);
		const projects = yield* query((db) =>
			db
				.select({ id: project.id })
				.from(project)
				.innerJoin(workspace, eq(workspace.id, project.workspaceId))
				.where(and(eq(project.deleting, true), eq(workspace.deleting, false)))
				.limit(limit),
		);
		return alreadyDue([
			...workspaces.map(({ id }) => ({ key: `workspace:${id}` })),
			...projects.map(({ id }) => ({ key: `project:${id}` })),
		]);
	});

function withDueDate({ key, dueAt }: { key: string; dueAt: Date | null }): DueItem[] {
	return dueAt === null ? [] : [{ key, dueAtMs: dueAt.getTime() }];
}

function alreadyDue(rows: readonly { key: string }[]): DueItem[] {
	return rows.map(({ key }) => ({ key, dueAtMs: ALREADY_DUE_MS }));
}
