export * as Usage from "./usage.ts";

import { DEFAULT_TIME_ZONE, type UsageMonth, type WorkspaceUsage } from "@sugabots/contracts";
import { and, eq, gte, isNotNull, lt, ne, or, type SQL, sql } from "drizzle-orm";
import { Context, DateTime, Effect, Layer } from "effect";
import { query, serviceOperations } from "../database/database.ts";
import { bot, modelProvider, modelRequest, providerModel, workspace } from "../database/schema.ts";
import type { CanManageWorkspace } from "../proofs/workspace-permissions.ts";
import { processLayer, Tier } from "../tiers.ts";

/** What a workspace's models cost, from the request ledger. */
export interface Interface {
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

const loadMonth = Effect.fn("Usage.loadMonth")(function* (workspaceId: string, month: UsageMonth) {
	const [place] = yield* query((db) =>
		db
			.select({ timeZone: workspace.timeZone })
			.from(workspace)
			.where(eq(workspace.id, workspaceId)),
	);
	const timeZone = place?.timeZone ?? DEFAULT_TIME_ZONE;
	const interruptedBefore = DateTime.toDate(
		DateTime.subtract(yield* DateTime.now, { minutes: INTERRUPTED_AFTER_MINUTES }),
	);
	const days = daysIn(month, timeZone);
	const inMonth = and(
		eq(modelRequest.workspaceId, workspaceId),
		gte(modelRequest.startedAt, new Date(days[0]?.startsAt ?? 0)),
		lt(modelRequest.startedAt, new Date(days.at(-1)?.endsAt ?? 0)),
		or(ne(modelRequest.outcome, "started"), lt(modelRequest.startedAt, interruptedBefore)),
	);
	const byBots = eq(modelRequest.purpose, "bot-turn");
	const bySystemBots = ne(modelRequest.purpose, "bot-turn");
	const byPersonalAssistants = eq(modelRequest.byPersonalAssistant, true);
	const usageColumns = {
		usd: sql<number>`coalesce(sum(${modelRequest.costUsd}), 0)`.mapWith(Number),
		// A failed request answered nothing, which providers don't charge for.
		// Any other request without a price might have cost something.
		unknownCostRequests:
			sql<number>`count(*) filter (where ${modelRequest.costUsd} is null and ${modelRequest.outcome} <> 'failed')`.mapWith(
				Number,
			),
	};
	const usageWhere = (where: SQL | undefined) =>
		query((db) => db.select(usageColumns).from(modelRequest).where(where)).pipe(
			Effect.map(([row]) => row ?? { usd: 0, unknownCostRequests: 0 }),
		);

	// One query at a time: inside a transaction the executor is one connection,
	// which runs them one after another anyway.
	const total = yield* usageWhere(inMonth);
	const systemBots = yield* usageWhere(and(inMonth, bySystemBots));
	const personalAssistants = yield* usageWhere(and(inMonth, byBots, byPersonalAssistants));
	// SQLite knows no time zones, so each day's bounds in the workspace's are sent with the query.
	const day = sql<string>`json_extract(day.value, '$.date')`;
	const dayRows = yield* query((db) =>
		db
			.select({ date: day, usd: usageColumns.usd })
			.from(modelRequest)
			.innerJoin(
				sql`json_each(${JSON.stringify(days)}) as day`,
				sql`${modelRequest.startedAt} >= json_extract(day.value, '$.startsAt')
					and ${modelRequest.startedAt} < json_extract(day.value, '$.endsAt')`,
			)
			.where(inMonth)
			.groupBy(day),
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
		days: days.map(({ date }) => ({ date, usd: costByDay.get(date) ?? 0 })),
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
