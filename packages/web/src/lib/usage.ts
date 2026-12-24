import type { TimeZone, UsageMonth, WorkspaceUsage } from "@sugabots/contracts";
import { useQuery } from "@tanstack/react-query";
import { Effect } from "effect";
import { client } from "@/api.ts";

/** Keep ledger totals separate so changing access refreshes only the roster. */
export function useResourceUsage(workspaceId: string) {
	return useQuery({
		queryKey: ["usage", workspaceId, "by-resource"],
		queryFn: ({ signal }) =>
			Effect.runPromise(client.api.usage.byResource({ params: { workspace: workspaceId } }), {
				signal,
			}),
		gcTime: 0,
	});
}

/** Keep the previous month visible only while stepping within the same calendar. */
export function useWorkspaceUsage(workspaceId: string, month: UsageMonth, timeZone: TimeZone) {
	return useQuery<WorkspaceUsage>({
		queryKey: ["usage", workspaceId, month, timeZone],
		placeholderData: (previous) => (previous?.timeZone === timeZone ? previous : undefined),
		queryFn: ({ signal }) =>
			Effect.runPromise(
				client.api.usage.month({ params: { workspace: workspaceId }, query: { month, timeZone } }),
				{ signal },
			),
	});
}

/** `YYYY-MM-DD` for `at` in `timeZone`. */
export function dateIn(at: Date, timeZone: string): string {
	// Canada writes dates the ISO way round.
	return new Intl.DateTimeFormat("en-CA", {
		timeZone,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
	}).format(at);
}

/** The month `by` months after `month`, or before it for a negative `by`. */
export function shiftMonth(month: UsageMonth, by: number): UsageMonth {
	const [year = 0, monthNumber = 1] = month.split("-").map(Number);
	const index = year * 12 + (monthNumber - 1) + by;
	return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;
}

/** "Sep": the three-letter month the design uses, which British English writes as "Sept". */
const shortMonth = new Intl.DateTimeFormat("en-US", { month: "short", timeZone: "UTC" });
const longMonth = new Intl.DateTimeFormat("en-US", { month: "long", timeZone: "UTC" });

const firstOf = (month: UsageMonth) => new Date(`${month}-01T00:00:00Z`);

/** "Sep 2026". */
export function monthLabel(month: UsageMonth): string {
	return `${shortMonth.format(firstOf(month))} ${month.slice(0, 4)}`;
}

/** "September 2026", for what is read out rather than shown. */
export function longMonthLabel(month: UsageMonth): string {
	return `${longMonth.format(firstOf(month))} ${month.slice(0, 4)}`;
}

/** "1 Sep", for a `YYYY-MM-DD` date. */
export function dayLabel(date: string): string {
	return `${Number(date.slice(8, 10))} ${shortMonth.format(firstOf(date.slice(0, 7)))}`;
}

const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

/** The smallest amount written as cents rather than as "less than a cent". */
const ONE_CENT = 0.01;

/**
 * "$94.20". An amount under a cent reads "<$0.01" rather than "$0.00", which
 * is kept for what cost nothing at all.
 */
export function formatUsd(usd: number): string {
	return usd > 0 && usd < ONE_CENT / 2 ? `<${dollars.format(ONE_CENT)}` : dollars.format(usd);
}
