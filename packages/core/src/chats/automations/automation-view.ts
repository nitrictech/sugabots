import {
	DEFAULT_RUN_PAGE_LIMIT,
	type ListedAutomationDefinition,
	type RestrictableAutomation,
	type RunPageQuery,
} from "@sugabots/contracts";
import { and, asc, desc, eq, isNotNull, isNull, type SQL, sql } from "drizzle-orm";
import { Effect } from "effect";
import { type Executor, query } from "../../database/database.ts";
import { automation, automationRun, message, placedChat } from "../../database/schema.ts";
import { earlierThan, encodeCursor, InvalidCursor, parseCursor } from "../cursor.ts";
import { stateWithPendingPause, toAutomation, triggersOf } from "./automation.ts";
import {
	latestRunOf,
	listStatusColumns,
	resultPosted,
	toListStatus,
	toRun,
	unavailableBotName,
} from "./execution.ts";

/**
 * automationsOf lists a reached project's automations by name, with their
 * instructions, triggers, latest run and whether they are failing.
 */
export const automationsOf = (project: {
	readonly workspaceId: string;
	readonly projectId: string;
}) =>
	Effect.gen(function* () {
		const rows = yield* query((db) => listedRows(db, automationsIn(project)));
		const triggers = yield* triggersOf(rows.map((row) => row.automation.id));
		return rows.map(
			(row): ListedAutomationDefinition => ({
				...toAutomation(row.automation, triggers.get(row.automation.id) ?? []),
				...(row.unavailableBotName !== null && { unavailableBotName: row.unavailableBotName }),
				status: toListStatus(row),
			}),
		);
	});

const automationsIn = (project: { readonly workspaceId: string; readonly projectId: string }) =>
	and(
		eq(automation.workspaceId, project.workspaceId),
		eq(automation.projectId, project.projectId),
		isNull(automation.deletedAt),
	);

export const restrictableAutomations = (project: {
	readonly workspaceId: string;
	readonly projectId: string;
}) =>
	query((db) =>
		db
			.select({
				id: automation.id,
				name: automation.name,
				state: automation.state,
				pauseAfterFailuresPendingAt: automation.pauseAfterFailuresPendingAt,
			})
			.from(automation)
			.where(automationsIn(project))
			.orderBy(asc(automation.name), asc(automation.id)),
	).pipe(
		Effect.map((rows): RestrictableAutomation[] =>
			rows.map((row) => ({
				id: row.id,
				name: row.name,
				state: stateWithPendingPause(row),
				restricted: true,
			})),
		),
	);

/**
 * A page of the runs of every automation of the project, the latest to move
 * first, removed automations' included.
 */
export const projectRunsPage = (
	workspaceId: string,
	projectId: string,
	page: RunPageQuery = { limit: DEFAULT_RUN_PAGE_LIMIT },
) =>
	runsPage(
		sql`${automation.workspaceId} = ${workspaceId} and ${automation.projectId} = ${projectId}`,
		page,
	);

/**
 * The automations `which` picks, by name, each with its latest run and whether
 * it is failing, for {@link toListStatus}.
 */
const listedRows = (db: Executor, which: SQL | undefined) => {
	const latest = latestRunOf(db);
	return db
		.select({ automation, unavailableBotName, ...listStatusColumns(latest) })
		.from(automation)
		.leftJoinLateral(latest, sql`true`)
		.where(which)
		.orderBy(asc(automation.name), asc(automation.id));
};

/**
 * A page of the runs `which` picks, by the run and its automation, open or
 * resolved as `page.resolution` asks, the latest to move first. A removed
 * automation keeps its runs, so they are listed as long as it was ever defined.
 */
const runsPage = (which: SQL, page: RunPageQuery) =>
	Effect.gen(function* () {
		const cursorPrefix = `activity:${page.resolution ?? "all"}:`;
		if (page.cursor && !page.cursor.startsWith(cursorPrefix)) return yield* new InvalidCursor();
		const before = page.cursor
			? yield* parseCursor(page.cursor.slice(cursorPrefix.length))
			: undefined;
		const rows = yield* query((db) =>
			db
				.select({
					run: automationRun,
					movedAt: runMovedAt,
					rootChatId: placedChat.rootChatId,
					posted: resultPosted(automationRun.id),
				})
				.from(automationRun)
				.innerJoin(automation, eq(automation.id, automationRun.automationId))
				.innerJoin(placedChat, eq(placedChat.id, automationRun.chatId))
				.where(
					and(
						which,
						page.resolution === "open" ? isNull(automationRun.resolvedAt) : undefined,
						page.resolution === "resolved" ? isNotNull(automationRun.resolvedAt) : undefined,
						before ? earlierThan(runMovedAt, automationRun.id, before) : undefined,
					),
				)
				.orderBy(desc(runMovedAt), desc(automationRun.id))
				.limit(page.limit + 1),
		);
		const items = rows.slice(0, page.limit);
		const last = items.at(-1);
		return {
			items: items.map(({ run, movedAt, rootChatId, posted }) => {
				if (!rootChatId) throw new Error(`Automation run ${run.id} is in no chat`);
				return { ...toRun(run, rootChatId, posted), lastMovedAt: movedAt.toISOString() };
			}),
			nextCursor:
				rows.length > page.limit && last
					? cursorPrefix + encodeCursor({ at: last.movedAt, id: last.run.id })
					: null,
		};
	});

/**
 * When a run last moved, as a chat's newest message orders it among chats:
 * its chat's newest message with words in it, else when it was accepted, so
 * a run somebody writes in comes back to the top. To the millisecond, which
 * is as precise as a page's cursor keeps it.
 */
const runMovedAt = sql<Date>`date_trunc('milliseconds', coalesce(
	(select max(${message.createdAt}) from ${message}
		where ${message.chatId} = ${automationRun.chatId} and ${message.content} <> ''),
	${automationRun.acceptedAt}
))`.mapWith(automationRun.acceptedAt);
