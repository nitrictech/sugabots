export * as Usage from "./usage.ts";

import {
	DEFAULT_TIME_ZONE,
	type ModelRequestTotals,
	type ResourceUsage,
	type UsageMonth,
	type WorkspaceUsage,
} from "@sugabots/contracts";
import { and, count, eq, gte, isNotNull, lt, ne, or, type SQL, sql } from "drizzle-orm";
import { Context, DateTime, Effect, Layer } from "effect";
import { query, serviceOperations } from "../database/database.ts";
import {
	bot,
	modelProvider,
	modelRequest,
	placedChat,
	project,
	providerModel,
	workspace,
} from "../database/schema.ts";
import { botForWorkspaceSettings, projectForWorkspaceSettings } from "../proofs/facts.ts";
import type { CanManageWorkspace } from "../proofs/workspace-permissions.ts";
import { processLayer, Tier } from "../tiers.ts";

/** What a workspace's models cost, from the request ledger. */
export interface Interface {
	/** All recorded costs by model for the projects and bots in Workspace Settings. */
	readonly byResource: <P, W>(canManage: CanManageWorkspace<P, W>) => Effect.Effect<ResourceUsage>;
	/**
	 * One month's usage in the workspace, with the month and its days in the
	 * workspace's time zone. It shows every bot's usage, so it takes managing
	 * the workspace; the Personal Assistants', each its own member's, only
	 * together.
	 */
	readonly month: <P, W>(
		canManage: CanManageWorkspace<P, W>,
		month: UsageMonth,
	) => Effect.Effect<WorkspaceUsage>;
}

export class Service extends Context.Service<Service, Interface>()("@sugabots/core/Usage") {
	declare readonly [Tier]: "process";
}

export const make = Effect.gen(function* () {
	const operation = yield* serviceOperations<Interface>("Usage");
	return Service.of({
		byResource: (canManage) =>
			operation("byResource", loadByResource(canManage.inWorkspace.workspace.value)),
		month: (canManage, month) =>
			operation("month", loadMonth(canManage.inWorkspace.workspace.value, month)),
	});
});

export const layerNoDeps = processLayer(Layer.effect(Service, make));

export const layer = layerNoDeps;

/**
 * How long a request can be out before it is taken to have been cut off by
 * its process stopping: twice the longest a request is waited on, which is
 * compaction's five minutes. One started more recently is still going, and is
 * left out rather than counted as of unknown cost.
 */
const INTERRUPTED_AFTER_MINUTES = 10;

const countedRequests = (workspaceId: string) =>
	Effect.gen(function* () {
		const interruptedBefore = DateTime.toDate(
			DateTime.subtract(yield* DateTime.now, { minutes: INTERRUPTED_AFTER_MINUTES }),
		);
		return and(
			eq(modelRequest.workspaceId, workspaceId),
			or(ne(modelRequest.outcome, "started"), lt(modelRequest.startedAt, interruptedBefore)),
		);
	});

const usageColumns = {
	usd: sql<number>`coalesce(sum(${modelRequest.costUsd}), 0)`.mapWith(Number),
	// A failed request answered nothing, which providers don't charge for.
	// Any other request without a price might have cost something.
	unknownCostRequests:
		sql<number>`count(*) filter (where ${modelRequest.costUsd} is null and ${modelRequest.outcome} <> 'failed')`.mapWith(
			Number,
		),
};

/** A deleted chat leaves its costs in the ledger, but no longer identifies its project. */
const loadByResource = (workspaceId: string) =>
	Effect.gen(function* () {
		const counted = yield* countedRequests(workspaceId);
		const totals = { model: modelRequest.model, requests: count(), ...usageColumns };
		const projects = yield* query((db) =>
			db
				.select({ id: project.id, totals })
				.from(modelRequest)
				.innerJoin(placedChat, eq(placedChat.id, modelRequest.chatId))
				.innerJoin(project, eq(project.id, placedChat.projectId))
				.where(and(counted, projectForWorkspaceSettings(workspaceId)))
				.groupBy(project.id, modelRequest.model)
				.orderBy(modelRequest.model),
		);
		const bots = yield* query((db) =>
			db
				.select({ id: bot.id, totals })
				.from(modelRequest)
				.innerJoin(bot, eq(modelRequest.botId, bot.id))
				.where(
					and(counted, eq(modelRequest.purpose, "bot-turn"), botForWorkspaceSettings(workspaceId)),
				)
				.groupBy(bot.id, modelRequest.model)
				.orderBy(modelRequest.model),
		);
		return { projects: totalsById(projects), bots: totalsById(bots) };
	});

function totalsById(rows: { id: string; totals: ModelRequestTotals }[]) {
	const result: Record<string, ModelRequestTotals[]> = {};
	for (const { id, totals } of rows) {
		result[id] ??= [];
		result[id].push(totals);
	}
	return result;
}

const loadMonth = Effect.fn("Usage.loadMonth")(function* (workspaceId: string, month: UsageMonth) {
	const [place] = yield* query((db) =>
		db
			.select({ timeZone: workspace.timeZone })
			.from(workspace)
			.where(eq(workspace.id, workspaceId)),
	);
	const timeZone = place?.timeZone ?? DEFAULT_TIME_ZONE;
	const firstDay = `${month}-01`;
	const inMonth = and(
		yield* countedRequests(workspaceId),
		gte(modelRequest.startedAt, sql`(${firstDay}::timestamp at time zone ${timeZone})`),
		lt(
			modelRequest.startedAt,
			sql`((${firstDay}::date + interval '1 month')::timestamp at time zone ${timeZone})`,
		),
	);
	const byBots = eq(modelRequest.purpose, "bot-turn");
	const bySystemBots = ne(modelRequest.purpose, "bot-turn");
	const byPersonalAssistants = eq(modelRequest.byPersonalAssistant, true);
	const usageWhere = (where: SQL | undefined) =>
		query((db) => db.select(usageColumns).from(modelRequest).where(where)).pipe(
			Effect.map(([row]) => row ?? { usd: 0, unknownCostRequests: 0 }),
		);

	// One query at a time: inside a transaction the executor is one connection,
	// which runs them one after another anyway.
	const total = yield* usageWhere(inMonth);
	const systemBots = yield* usageWhere(and(inMonth, bySystemBots));
	const personalAssistants = yield* usageWhere(and(inMonth, byBots, byPersonalAssistants));
	const dayRows = yield* query((db) =>
		db
			.select({
				date: sql<string>`to_char(${modelRequest.startedAt} at time zone ${timeZone}, 'YYYY-MM-DD')`,
				usd: usageColumns.usd,
			})
			.from(modelRequest)
			.where(inMonth)
			// By position: the time zone is a parameter, and the same expression
			// written again would be a different one to Postgres.
			.groupBy(sql`1`),
	);
	const bots = yield* query((db) =>
		db
			.select({
				botId: sql<string>`${modelRequest.botId}`,
				name: bot.name,
				color: bot.color,
				eyes: bot.eyes,
				shape: bot.shape,
				...usageColumns,
			})
			.from(modelRequest)
			.leftJoin(bot, eq(bot.id, modelRequest.botId))
			.where(
				and(
					inMonth,
					byBots,
					isNotNull(modelRequest.botId),
					eq(modelRequest.byPersonalAssistant, false),
				),
			)
			.groupBy(modelRequest.botId, bot.name, bot.color, bot.eyes, bot.shape),
	);
	const models = yield* query((db) =>
		db
			.select({
				model: modelRequest.model,
				displayName: providerModel.displayName,
				providerName: modelProvider.name,
				builtIn: modelRequest.builtIn,
				...usageColumns,
			})
			.from(modelRequest)
			.leftJoin(modelProvider, eq(modelProvider.id, modelRequest.providerId))
			.leftJoin(
				providerModel,
				and(
					eq(providerModel.providerId, modelRequest.providerId),
					eq(providerModel.modelId, modelRequest.model),
				),
			)
			.where(inMonth)
			.groupBy(
				modelRequest.model,
				modelRequest.providerId,
				modelRequest.builtIn,
				modelProvider.name,
				providerModel.displayName,
			),
	);
	const costByDay = new Map(dayRows.map((row) => [row.date, row.usd]));
	return {
		month,
		timeZone,
		...total,
		days: datesIn(month).map((date) => ({ date, usd: costByDay.get(date) ?? 0 })),
		bots: mostExpensiveFirst(bots),
		models: mostExpensiveFirst(models),
		systemBots,
		personalAssistants,
	} satisfies WorkspaceUsage;
});

function mostExpensiveFirst<Row extends { usd: number; unknownCostRequests: number }>(
	rows: readonly Row[],
): Row[] {
	return rows.toSorted(
		(left, right) => right.usd - left.usd || right.unknownCostRequests - left.unknownCostRequests,
	);
}

const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;

/** Every date of `month`, as `YYYY-MM-DD`, first to last. */
function datesIn(month: UsageMonth): string[] {
	const [year = 0, monthNumber = 1] = month.split("-").map(Number);
	const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
	const days = monthNumber === 2 && leap ? 29 : (DAYS_IN_MONTH[monthNumber - 1] ?? 30);
	return Array.from(
		{ length: days },
		(_, index) => `${month}-${String(index + 1).padStart(2, "0")}`,
	);
}
