import type { AutomationListStatus, Run, RunState } from "@sugabots/contracts";
import { eq, type SQL, type SQLWrapper, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import { Effect } from "effect";
import { query } from "../../database/database.ts";
import type * as schema from "../../database/schema.ts";
import {
	automation,
	automationRun,
	bot,
	message,
	project,
	projectBot,
} from "../../database/schema.ts";
import { outerColumn } from "../../database/sql.ts";

/**
 * A run as the API describes it, listed in the chat `rootChatId`,
 * which `posted` a result or not (see `resultPosted`).
 */
export function toRun(row: schema.RunRow, rootChatId: string, posted: boolean): Run {
	return {
		id: row.id,
		automationId: row.automationId,
		workspaceId: row.workspaceId,
		botId: row.botId,
		chatId: row.chatId,
		rootChatId,
		automationName: row.automationName,
		instructions: row.instructions,
		trigger: row.trigger,
		state: row.state,
		error: row.error,
		posted,
		acceptedAt: row.acceptedAt.toISOString(),
		startedAt: row.startedAt?.toISOString() ?? null,
		finishedAt: row.finishedAt?.toISOString() ?? null,
		resolvedAt: row.resolvedAt?.toISOString() ?? null,
	};
}

/**
 * Whether the run `runId` posted a result, as a SQL condition. Every
 * result is posted in the automation's feed, whatever else it goes to.
 */
export const resultPosted = (runId: SQLWrapper) =>
	sql<boolean>`exists (select 1 from ${message} where ${message.runId} = ${runId})`.mapWith(
		Boolean,
	);

/** The id of the automation run whose chat is `chatId`, as a scalar subquery; null for any other chat. */
const runIdOf = (chatId: SQLWrapper) => sql<string | null>`(
	select chat_run.id
	from ${automationRun} chat_run
	where chat_run.chat_id = ${chatId}
)`;

/**
 * The id of the automation run the chat `chatId` belongs to, if any.
 * Settlement and work admission read it inside their transaction, and the
 * database runs one transaction at a time, so what they read about the run
 * stands until their transaction ends.
 */
export const runIdOfChat = Effect.fn("Run.runIdOfChat")(function* (chatId: string) {
	const rows = yield* query((db) =>
		db.all<{ id: string | null }>(sql`select ${runIdOf(sql`${chatId}`)} as id`),
	);
	return rows[0]?.id ?? undefined;
});

/**
 * A queued or running run takes work until it has started ending.
 */
export const automationAcceptsWork = Effect.fn("Run.automationAcceptsWork")(function* (
	runId: string,
) {
	const [execution] = yield* query((db) =>
		db
			.select({
				state: automationRun.state,
				pendingTerminalState: automationRun.pendingTerminalState,
			})
			.from(automationRun)
			.where(eq(automationRun.id, runId))
			.limit(1),
	);
	return (
		execution !== undefined &&
		execution.pendingTerminalState === null &&
		(execution.state === "queued" || execution.state === "running")
	);
});

/** A named bot stays on the automation even after removal or deletion. */
export const unavailableBotName = sql<string | null>`(
	select ${bot.name} from ${bot}
	where ${bot.id} = ${automation.targetBotId}
	and (${bot.deleted} or not exists (
		select 1 from ${projectBot}
		where ${projectBot.projectId} = ${automation.projectId}
		and ${projectBot.botId} = ${automation.targetBotId}
	))
)`;

/** All lists count a missing target or a failed run unless a member paused the automation. */
export function automationFailing(
	latestRunState: SQLWrapper = latestRunStateOf(automation.id),
): SQL<boolean> {
	return sql<boolean>`(
		${automation.pausedAfterFailuresAt} is not null
		or ${automation.pauseAfterFailuresPendingAt} is not null
		or (${automation.state} = 'enabled' and (
			coalesce(${latestRunState} = 'failed', false)
			or ${unavailableBotName} is not null
			or (${automation.targetBotId} is null and exists (
				select 1 from ${project} as target
				where target.id = ${automation.projectId} and target.lead_bot_id is null
			))
		))
	)`.mapWith(Boolean);
}

/**
 * The latest run of an automation, by when it was accepted, the later id
 * breaking a tie: a query over `automation` left joins it on
 * `isLatestRun` and selects `listStatusColumns()`. No row before it has run.
 */
export const latestRun = alias(automationRun, "latest_run");

/** The join condition for `latestRun` in a query over `automation`. */
export const isLatestRun = sql`${latestRun.id} = (
	select ${automationRun.id} from ${automationRun}
	where ${automationRun.automationId} = ${outerColumn(automation.id)}
	order by ${automationRun.acceptedAt} desc, ${automationRun.id} desc
	limit 1
)`;

/**
 * The columns {@link toListStatus} reads, to select in a query over
 * `automation` that left joins {@link latestRun}.
 */
export function listStatusColumns() {
	return {
		latestRun: {
			id: latestRun.id,
			state: latestRun.state,
			error: latestRun.error,
			acceptedAt: latestRun.acceptedAt,
			// Null without a run, so drizzle reads the joined run as absent.
			posted:
				sql<boolean>`case when ${latestRun.id} is not null then ${resultPosted(latestRun.id)} end`.mapWith(
					Boolean,
				),
		},
		failing: automationFailing(latestRun.state),
	};
}

/** How a listed automation stands, from its {@link listStatusColumns} row, none before it has run, and whether it is failing. */
export function toListStatus(row: {
	failing: boolean;
	latestRun: {
		id: string;
		state: RunState;
		error: string | null;
		acceptedAt: Date;
		posted: boolean;
	} | null;
}): AutomationListStatus {
	const latest = row.latestRun;
	return {
		failing: row.failing,
		latestRun: latest && { ...latest, acceptedAt: latest.acceptedAt.toISOString() },
	};
}

/** The state of the latest run of the automation `automationId`, or null before it has run, as a value for a query. */
function latestRunStateOf(automationId: SQLWrapper): SQL<RunState | null> {
	return sql<RunState | null>`(
		select ${automationRun.state} from ${automationRun}
		where ${automationRun.automationId} = ${automationId}
		order by ${automationRun.acceptedAt} desc, ${automationRun.id} desc
		limit 1
	)`;
}
