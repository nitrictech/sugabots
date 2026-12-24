import { Schema } from "effect";
import { botColorSchema, botEyesSchema, botShapeSchema } from "./bots.ts";
import { builtInProviderIdSchema } from "./built-in-providers.ts";
import { timeZoneSchema } from "./time-zones.ts";
import { uuidSchema } from "./uuid.ts";

/** A calendar month, as `YYYY-MM`. */
const usageMonthSchema = Schema.String.check(Schema.isPattern(/^(?!0000)\d{4}-(0[1-9]|1[0-2])$/));
export type UsageMonth = typeof usageMonthSchema.Type;

export const usageQuerySchema = Schema.Struct({
	month: usageMonthSchema,
	/** The viewer's calendar for this report. Defaults to UTC when omitted. */
	timeZone: Schema.optional(timeZoneSchema),
});

const usdSchema = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));
const countSchema = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

/** Unknown costs are excluded from every dollar amount. */
const usageFields = {
	usd: usdSchema,
	unknownCostRequests: countSchema,
};

/** The ledger totals for one model, without identifying individual requests. */
const modelRequestTotalsSchema = Schema.Struct({
	model: Schema.String,
	requests: countSchema,
	...usageFields,
});
export type ModelRequestTotals = typeof modelRequestTotalsSchema.Type;

/** Retained chats identify their project. Bot turns identify their bot even after chat deletion. */
export const resourceUsageSchema = Schema.Struct({
	projects: Schema.Record(uuidSchema, Schema.Array(modelRequestTotalsSchema)),
	bots: Schema.Record(uuidSchema, Schema.Array(modelRequestTotalsSchema)),
});
export type ResourceUsage = typeof resourceUsageSchema.Type;

/** Each request counts once, including reported or estimated amounts of zero. */
const usageTotalsSchema = Schema.Struct({
	...usageFields,
	reportedRequests: countSchema,
	estimatedRequests: countSchema,
	/** No separate cost per request, including local and subscription use. */
	coveredRequests: countSchema,
});
export type UsageTotals = typeof usageTotalsSchema.Type;

const usageDaySchema = Schema.Struct({
	/** `YYYY-MM-DD`, in the query's time zone. */
	date: Schema.String,
	...usageTotalsSchema.fields,
});

/** A bot's usage: the requests its own turns made. */
const botUsageSchema = Schema.Struct({
	botId: Schema.String,
	/** Null for a bot that has since been deleted. */
	name: Schema.NullOr(Schema.String),
	color: Schema.NullOr(botColorSchema),
	eyes: Schema.NullOr(botEyesSchema),
	shape: Schema.NullOr(botShapeSchema),
	...usageTotalsSchema.fields,
});

/** A model's usage through one provider, the bots' and the system bots' together. */
const modelUsageSchema = Schema.Struct({
	/** The model id sent to the provider. */
	model: Schema.String,
	displayName: Schema.NullOr(Schema.String),
	/** The provider's name now; null for one that has since been removed. */
	providerName: Schema.NullOr(Schema.String),
	builtIn: Schema.NullOr(builtInProviderIdSchema),
	...usageTotalsSchema.fields,
});

export const workspaceUsageSchema = Schema.Struct({
	month: usageMonthSchema,
	/** The IANA time zone used for both the month and its days. */
	timeZone: Schema.String,
	...usageTotalsSchema.fields,
	reportedUsd: usdSchema,
	estimatedUsd: usdSchema,
	/** Every day of the month, first to last, including those still to come. */
	days: Schema.Array(usageDaySchema),
	/** Most expensive first, with starter bots grouped separately. */
	bots: Schema.Array(botUsageSchema),
	/** Older bot turns for which the ledger recorded no bot ID. */
	unknownBot: Schema.optional(usageTotalsSchema),
	models: Schema.Array(modelUsageSchema),
	/** Compaction and model tests. */
	systemBots: usageTotalsSchema,
	/** Members' starter bots together, without naming any member. */
	personalAssistants: usageTotalsSchema,
});
export type WorkspaceUsage = typeof workspaceUsageSchema.Type;
