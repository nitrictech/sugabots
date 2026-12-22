export * as Usage from "./usage.ts";

import {
	DEFAULT_TIME_ZONE,
	type ModelRequestTotals,
	type ResourceUsage,
	type TimeZone,
	timeZoneSchema,
	type UsageMonth,
	type UsageTotals,
	type WorkspaceUsage,
} from "@sugabots/contracts";
import { TimeZoneUnknown } from "@sugabots/contracts/errors/workspace";
import { and, count, eq, gte, inArray, lt, ne, or, type SQL, sql } from "drizzle-orm";
import { Context, DateTime, Effect, Layer, Schema } from "effect";
import { query, serviceOperations } from "../database/database.ts";
import {
	bot,
	modelProvider,
	modelRequest,
	placedChat,
	project,
	providerModel,
} from "../database/schema.ts";
import { botForWorkspaceSettings, projectForWorkspaceSettings } from "../proofs/facts.ts";
import type { CanManageWorkspace } from "../proofs/workspace-permissions.ts";
import { processLayer, Tier } from "../tiers.ts";

/** What a workspace's models cost, from the request ledger. */
export interface Interface {
	/** All recorded costs by model for the projects and bots in Workspace Settings. */
	readonly byResource: <P, W>(canManage: CanManageWorkspace<P, W>) => Effect.Effect<ResourceUsage>;
	/** One month in the viewer's chosen calendar, with starter bots grouped together. */
	readonly month: <P, W>(
		canManage: CanManageWorkspace<P, W>,
		month: UsageMonth,
		timeZone?: TimeZone,
	) => Effect.Effect<WorkspaceUsage, TimeZoneUnknown>;
}

export class Service extends Context.Service<Service, Interface>()("@sugabots/core/Usage") {
	declare readonly [Tier]: "process";
}

export const make = Effect.gen(function* () {
	const operation = yield* serviceOperations<Interface>("Usage");
	return Service.of({
		byResource: (canManage) =>
			operation("byResource", loadByResource(canManage.inWorkspace.workspace.value)),
		month: (canManage, month, timeZone = DEFAULT_TIME_ZONE) =>
			operation("month", loadMonth(canManage.inWorkspace.workspace.value, month, timeZone)),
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

const countRequests = (condition: SQL) =>
	sql<number>`count(*) filter (where ${condition})`.mapWith(Number);

const usageColumns = {
	usd: sql<number>`coalesce(sum(${modelRequest.costUsd}), 0)`.mapWith(Number),
	unknownCostRequests: countRequests(
		sql`${modelRequest.costUsd} is null and ${modelRequest.outcome} <> 'failed'`,
	),
};

const reported = eq(modelRequest.costSource, "provider-reported");
const covered = inArray(modelRequest.costSource, ["local", "subscription"]);
// Every other non-null source is the version of the rates used for an estimate.
const estimated = sql`not (${reported} or ${covered})`;
const costWhere = (condition: SQL) =>
	sql<number>`coalesce(sum(${modelRequest.costUsd}) filter (where ${condition}), 0)`.mapWith(
		Number,
	);

const reportColumns = {
	...usageColumns,
	reportedRequests: countRequests(reported),
	estimatedRequests: countRequests(estimated),
	// A failed request answered nothing, so there's no separate cost.
	coveredRequests: countRequests(
		sql`${covered} or (${modelRequest.costUsd} is null and ${modelRequest.outcome} = 'failed')`,
	),
};

const noRequests: UsageTotals = {
	usd: 0,
	reportedRequests: 0,
	estimatedRequests: 0,
	coveredRequests: 0,
	unknownCostRequests: 0,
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

const loadMonth = Effect.fn("Usage.loadMonth")(function* (
	workspaceId: string,
	month: UsageMonth,
	timeZone: TimeZone,
) {
	if (!Schema.is(timeZoneSchema)(timeZone)) return yield* new TimeZoneUnknown();
	const days = daysIn(month, timeZone);
	const inMonth = and(
		yield* countedRequests(workspaceId),
		gte(modelRequest.startedAt, new Date(days[0]?.startsAt ?? 0)),
		lt(modelRequest.startedAt, new Date(days.at(-1)?.endsAt ?? 0)),
	);
	const byBots = eq(modelRequest.purpose, "bot-turn");
	const bySystemBots = ne(modelRequest.purpose, "bot-turn");
	const byPersonalAssistants = eq(modelRequest.byPersonalAssistant, true);
	const usageWhere = (where: SQL | undefined) =>
		query((db) => db.select(reportColumns).from(modelRequest).where(where)).pipe(
			Effect.map(([row]) => row ?? noRequests),
		);

	// One query at a time: inside a transaction the executor is one connection,
	// which runs them one after another anyway.
	const [total] = yield* query((db) =>
		db
			.select({
				...reportColumns,
				reportedUsd: costWhere(reported),
				estimatedUsd: costWhere(estimated),
			})
			.from(modelRequest)
			.where(inMonth),
	);
	const systemBots = yield* usageWhere(and(inMonth, bySystemBots));
	const personalAssistants = yield* usageWhere(and(inMonth, byBots, byPersonalAssistants));
	// SQLite knows no time zones, so each day's bounds in the viewer's are sent with the query.
	const day = sql<string>`json_extract(day.value, '$.date')`;
	const dayRows = yield* query((db) =>
		db
			.select({
				date: day,
				...reportColumns,
			})
			.from(modelRequest)
			.innerJoin(
				sql`json_each(${JSON.stringify(days)}) as day`,
				sql`${modelRequest.startedAt} >= json_extract(day.value, '$.startsAt')
					and ${modelRequest.startedAt} < json_extract(day.value, '$.endsAt')`,
			)
			.where(inMonth)
			.groupBy(day),
	);
	const botRows = yield* query((db) =>
		db
			.select({
				botId: modelRequest.botId,
				name: bot.name,
				color: bot.color,
				eyes: bot.eyes,
				shape: bot.shape,
				totals: reportColumns,
			})
			.from(modelRequest)
			.leftJoin(bot, eq(bot.id, modelRequest.botId))
			.where(and(inMonth, byBots, eq(modelRequest.byPersonalAssistant, false)))
			.groupBy(modelRequest.botId, bot.name, bot.color, bot.eyes, bot.shape),
	);
	const models = yield* query((db) =>
		db
			.select({
				model: modelRequest.model,
				displayName: providerModel.displayName,
				providerName: modelProvider.name,
				builtIn: modelRequest.builtIn,
				...reportColumns,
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
			// Names are unique in a workspace. Once removed, providers with the same
			// built-in and model are indistinguishable in the report.
			.groupBy(
				modelRequest.model,
				modelRequest.builtIn,
				modelProvider.name,
				providerModel.displayName,
			),
	);
	const byDay = new Map(dayRows.map((row) => [row.date, row]));
	const bots = botRows.flatMap(({ botId, totals, ...details }) =>
		botId === null ? [] : [{ botId, ...details, ...totals }],
	);
	return {
		month,
		timeZone,
		...(total ?? { ...noRequests, reportedUsd: 0, estimatedUsd: 0 }),
		days: days.map(({ date }) => byDay.get(date) ?? { date, ...noRequests }),
		bots: mostExpensiveFirst(bots),
		unknownBot: botRows.find((row) => row.botId === null)?.totals,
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

/** A day of a month in a time zone: its date, and when it starts and ends there, in milliseconds since 1970. */
interface Day {
	readonly date: string;
	readonly startsAt: number;
	readonly endsAt: number;
}

/** Every day of `month` in `timeZone`, first to last. */
function daysIn(month: UsageMonth, timeZone: string): Day[] {
	const [year = 0, monthNumber = 1] = month.split("-").map(Number);
	const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
	const length = monthNumber === 2 && leap ? 29 : (DAYS_IN_MONTH[monthNumber - 1] ?? 30);
	// A day past the month's last is the next month's first.
	const midnight = (day: number) =>
		DateTime.toEpochMillis(
			DateTime.makeZonedUnsafe(
				{ year, month: monthNumber, day },
				{ timeZone, adjustForTimeZone: true },
			),
		);
	return Array.from({ length }, (_, index) => ({
		date: `${month}-${String(index + 1).padStart(2, "0")}`,
		startsAt: midnight(index + 1),
		endsAt: midnight(index + 2),
	}));
}
