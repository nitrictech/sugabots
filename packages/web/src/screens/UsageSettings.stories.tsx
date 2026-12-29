import type { UsageTotals, WorkspaceUsage } from "@sugabots/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { HttpResponse, http } from "msw";
import { type ReactNode, useEffect, useState } from "react";
import { expect, screen, waitFor, within } from "storybook/test";
import preview from "#storybook/preview";
import { Surface } from "@/ui/primitives/surface.tsx";
import { UsageSettings } from "./UsageSettings.tsx";

const workspaceId = "0199a3a0-0000-7000-8000-000000000001";
const usageUrl = `${import.meta.env.VITE_API_URL}/workspaces/${workspaceId}/usage`;

const none: UsageTotals = {
	usd: 0,
	reportedRequests: 0,
	estimatedRequests: 0,
	coveredRequests: 0,
	unknownCostRequests: 0,
};
const estimated = (usd: number, estimatedRequests = 1) => ({ ...none, usd, estimatedRequests });
const reported = (usd: number) => ({ ...none, usd, reportedRequests: 1 });
const covered = { ...none, coveredRequests: 1 };
const unknown = { ...none, unknownCostRequests: 3 };

function days(month: string, totals: UsageTotals[]) {
	const last = new Date(`${month}-01T00:00:00Z`);
	last.setUTCMonth(last.getUTCMonth() + 1, 0);
	return Array.from({ length: last.getUTCDate() }, (_, index) => ({
		date: `${month}-${String(index + 1).padStart(2, "0")}`,
		...(totals[index] ?? none),
	}));
}

function bot(
	name: string,
	color: WorkspaceUsage["bots"][number]["color"],
	eyes: WorkspaceUsage["bots"][number]["eyes"],
	totals: UsageTotals,
) {
	return { botId: `bot-${name}`, name, color, eyes, shape: "circle" as const, ...totals };
}

function model(
	id: string,
	displayName: string,
	providerName: string,
	builtIn: WorkspaceUsage["models"][number]["builtIn"],
	totals: UsageTotals,
) {
	return { model: id, displayName, providerName, builtIn, ...totals };
}

const september: WorkspaceUsage = {
	month: "2026-09",
	timeZone: "UTC",
	usd: 94.204,
	reportedUsd: 6.004,
	estimatedUsd: 88.2,
	reportedRequests: 2,
	estimatedRequests: 24,
	coveredRequests: 1,
	unknownCostRequests: 0,
	days: days("2026-09", [
		...[
			3.9, 5.1, 4.6, 5.8, 4.6, 0.9, 0.6, 3.2, 4.4, 4.7, 4.1, 3.6, 1.0, 0.8, 3.7, 5.1, 5.6, 4.6, 4.9,
			1.4, 1.0, 4.3, 5.4,
		].map((usd) => estimated(usd)),
		{ ...reported(6.004), reportedRequests: 2 },
		{ ...estimated(4.9), coveredRequests: 1 },
	]),
	bots: [
		bot("Growth Desk", "green", "pill", { ...estimated(30.144, 9), reportedRequests: 2 }),
		bot("Linear Handler", "orange", "square", estimated(16.01, 5)),
		bot("Chief", "purple", "arc", estimated(13.19, 3)),
		bot("Account Manager", "sky", "dot", estimated(10.36, 2)),
		bot("Lead Researcher", "ice", "wink", estimated(7.54)),
		bot("On-call", "rose", "dot", estimated(4.71)),
		bot("Inbox Manager", "yellow", "pill", estimated(3.77)),
		bot("Scheduler", "teal", "square", estimated(2.83)),
	],
	models: [
		model("claude-sonnet-4-5", "Claude Sonnet", "Anthropic", "anthropic", estimated(47.7, 10)),
		model("claude-haiku-4-5", "Claude Haiku", "Anthropic", "anthropic", estimated(21.66, 7)),
		model("gpt-5", "GPT-5", "OpenAI", "openai", estimated(18.84, 7)),
		model("deepseek/deepseek-v3", "DeepSeek V3", "OpenRouter", "openrouter", reported(6)),
		model(
			"anthropic/claude-haiku-4.5",
			"Anthropic: Claude Haiku 4.5",
			"OpenRouter",
			"openrouter",
			reported(0.004),
		),
		model("qwen3.5:4b", "Qwen 3.5 4B", "Ollama", "ollama", covered),
	],
	systemBots: estimated(5.65),
	personalAssistants: covered,
};

function usageMonth(month: string, usage?: UsageTotals, name = "Growth Desk"): WorkspaceUsage {
	const totals = usage ?? none;
	return {
		...totals,
		month,
		timeZone: "UTC",
		reportedUsd: totals.reportedRequests ? totals.usd : 0,
		estimatedUsd: totals.estimatedRequests ? totals.usd : 0,
		days: days(month, [totals]),
		bots: usage ? [bot(name, "green", "pill", totals)] : [],
		models: usage ? [model("small", "Small", "Custom", null, totals)] : [],
		systemBots: none,
		personalAssistants: none,
	};
}

const august = usageMonth("2026-08", { ...none, coveredRequests: 15 });

const answering = (...months: WorkspaceUsage[]) =>
	http.get(usageUrl, ({ request }) => {
		const params = new URL(request.url).searchParams;
		const month = params.get("month") ?? "";
		const found = months.find((usage) => usage.month === month);
		return HttpResponse.json({
			...(found ?? usageMonth(month)),
			timeZone: params.get("timeZone"),
		});
	});

function QueryPreview({ children }: { children: ReactNode }) {
	const [queryClient] = useState(
		() => new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } }),
	);
	useEffect(() => () => queryClient.clear(), [queryClient]);
	return (
		<QueryClientProvider client={queryClient}>
			<Surface className="flex min-h-screen flex-col">{children}</Surface>
		</QueryClientProvider>
	);
}

const meta = preview.meta({
	title: "Views/UsageSettings",
	component: UsageSettings,
	args: { workspaceId, now: new Date("2026-09-27T12:00:00Z") },
	parameters: {
		layout: "fullscreen",
		// Inline docs examples share MSW handlers; separate frames keep their responses independent.
		docs: { story: { inline: false, height: "900px" } },
	},
	decorators: [
		(Story, context) => (
			<QueryPreview key={context.id}>
				<Story />
			</QueryPreview>
		),
	],
	beforeEach({ msw }) {
		msw.use(answering(september, august));
	},
});

/** The viewer's local calendar and the two sources of the month's dollar total. */
export const ByBot = meta.story({
	play: async ({ canvas }) => {
		await expect(await canvas.findByText("$94.20")).toBeInTheDocument();
		await expect(canvas.getByText(Intl.DateTimeFormat().resolvedOptions().timeZone)).toBeVisible();
		await expect(canvas.getByText("Reported $6.00 for 2 requests")).toBeVisible();
		await expect(canvas.getByText("Estimated $88.20 for 24 requests")).toBeVisible();
		await expect(canvas.getByText("Starter bots")).toBeVisible();
		await expect(canvas.getByText("System bots")).toBeVisible();
		await expect(canvas.getByRole("button", { name: "Next month" })).toBeDisabled();
	},
});

/** An elapsed day has a cost on hover or tap. Future days have no reading. */
export const DayCosts = meta.story({
	play: async ({ canvas, userEvent }) => {
		const chart = await canvas.findByRole("img", { name: /Daily costs/ });
		const { left, top, width, height } = chart.getBoundingClientRect();
		const atDay = (day: number) => ({
			target: chart,
			coords: {
				clientX: left + (width * (day - 0.5)) / september.days.length,
				clientY: top + height / 2,
			},
		});
		await userEvent.pointer(atDay(10));
		await waitFor(() => expect(canvas.getByRole("status")).toHaveTextContent("10 Sep $4.70"));
		await userEvent.pointer(atDay(29));
		await waitFor(() => expect(canvas.queryByRole("status")).not.toBeInTheDocument());
		await userEvent.pointer({ ...atDay(16), keys: "[TouchA]" });
		await waitFor(() => expect(canvas.getByRole("status")).toHaveTextContent("16 Sep $5.10"));
	},
});

/** Local requests are covered. A reported fraction of a cent is still a known cost. */
export const ByModel = meta.story({
	play: async ({ canvas, userEvent }) => {
		await userEvent.click(await canvas.findByRole("tab", { name: "Model" }));
		await expect(canvas.getByText("Qwen 3.5 4B")).toBeInTheDocument();
		await expect(
			within(canvas.getByRole("tabpanel", { name: "Model" })).getByText("Covered"),
		).toBeVisible();
		await expect(canvas.getByText("$21.66")).toBeInTheDocument();
		await expect(canvas.getByText("Anthropic: Claude Haiku 4.5")).toBeInTheDocument();
		await expect(canvas.getByText("<$0.01")).toBeInTheDocument();
	},
});

/** A long bot name and a large total both fit on a narrow screen. */
export const LongName = meta.story({
	globals: { viewport: { value: "iphone5", isRotated: false } },
	beforeEach({ msw }) {
		msw.use(
			answering(
				usageMonth("2026-09", reported(12564.19), "NorthAmericaProductionWorkspaceAssistant"),
			),
		);
	},
	play: async ({ canvas, canvasElement }) => {
		const name = await canvas.findByText("NorthAmericaProductionWorkspaceAssistant");
		await expect(name.scrollWidth).toBeLessThanOrEqual(name.clientWidth);
		await expect(canvasElement.scrollWidth).toBeLessThanOrEqual(canvasElement.clientWidth);
		await expect(canvas.getAllByText("$12,564.19")).toHaveLength(2);
	},
});

/** A month of covered requests has no separate dollar total. */
export const EarlierMonth = meta.story({
	play: async ({ canvas, userEvent }) => {
		await userEvent.click(await canvas.findByRole("button", { name: "Previous month" }));
		await expect(await canvas.findByText("Aug 2026")).toBeVisible();
		const summary = within(await canvas.findByRole("region", { name: "Usage in August 2026" }));
		await expect(summary.getByText("Covered")).toBeVisible();
		await expect(summary.getByText("15 requests")).toBeVisible();
		await expect(canvas.getByRole("button", { name: "Next month" })).toBeEnabled();
	},
});

/** An unknown cost is counted even on a day with no amount to chart. */
export const SomeUnknownCost = meta.story({
	beforeEach({ msw }) {
		msw.use(
			answering({
				...september,
				unknownCostRequests: 3,
				days: september.days.map((day) =>
					day.date === "2026-09-26" ? { ...day, ...unknown } : day,
				),
				unknownBot: unknown,
				models: [...september.models, model("small", "Small", "Custom", null, unknown)],
			}),
		);
	},
	play: async ({ canvas, userEvent }) => {
		await expect(
			await canvas.findByText("This total excludes 3 requests with unknown costs."),
		).toBeVisible();
		await expect(canvas.getByText("Unknown bot")).toBeVisible();
		await expect(canvas.getByText("Unknown")).toBeVisible();
		await userEvent.click(canvas.getByRole("tab", { name: "Day" }));
		const byDay = within(canvas.getByRole("tabpanel", { name: "Day" }));
		await expect(byDay.getByText("26 Sep")).toBeVisible();
		await expect(byDay.getByText("3 unknown")).toBeVisible();
		await expect(canvas.queryByText("$0.00")).not.toBeInTheDocument();
	},
});

/** No dollar amount is shown when the only request has an unknown cost. */
export const UnknownCost = meta.story({
	beforeEach({ msw }) {
		msw.use(answering(usageMonth("2026-09", { ...none, unknownCostRequests: 1 })));
	},
	play: async ({ canvas }) => {
		await expect(
			await canvas.findByText("This total excludes 1 request with an unknown cost."),
		).toBeVisible();
		await expect(canvas.queryByText("$0.00")).not.toBeInTheDocument();
	},
});

export const NoUsage = meta.story({
	beforeEach({ msw }) {
		msw.use(answering());
	},
	play: async ({ canvas }) => {
		await expect(await canvas.findByText("No model requests in September 2026.")).toBeVisible();
		await expect(canvas.getByText("$0.00")).toBeVisible();
	},
});

/** At the same instant, the current month is September in New York and October in Sydney. */
export const ReportTimeZone = meta.story({
	tags: ["ai-generated"],
	args: { now: new Date("2026-09-30T20:00:00Z") },
	beforeEach({ msw }) {
		msw.use(
			http.get(usageUrl, ({ request }) => {
				const params = new URL(request.url).searchParams;
				const timeZone = params.get("timeZone");
				const month = params.get("month") ?? "";
				const usage =
					timeZone === "America/New_York" && month === "2026-09" ? september : usageMonth(month);
				return HttpResponse.json({ ...usage, timeZone });
			}),
		);
	},
	play: async ({ canvas, userEvent }) => {
		const filterZones = async (query: string) => {
			await userEvent.click(
				await canvas.findByRole("combobox", { name: /Change report time zone/ }),
			);
			const input = await screen.findByRole("combobox", { name: "Search time zones" });
			await waitFor(() => expect(input).toHaveFocus());
			await userEvent.keyboard(query);
			return input;
		};
		await userEvent.click(await canvas.findByRole("tab", { name: "Day" }));
		const search = await filterZones("new york");
		await userEvent.click(await screen.findByRole("option", { name: "America/New_York" }));
		// While the picker closes, its search field is still present but ignores clicks.
		await waitFor(() => expect(search).not.toBeInTheDocument());
		await expect(await canvas.findByText("$94.20")).toBeVisible();
		await filterZones("sydney");
		await userEvent.keyboard("{Enter}");
		await expect(await canvas.findByText("No model requests in October 2026.")).toBeVisible();
		await expect(canvas.getByRole("tabpanel", { name: "Day" })).toBeVisible();
		await userEvent.click(canvas.getByRole("button", { name: "Previous month" }));
		await expect(await canvas.findByText("No model requests in September 2026.")).toBeVisible();
		await expect(canvas.getByText("Australia/Sydney")).toBeVisible();
	},
});

/** The time zone and month remain available when a report can't be loaded. */
export const Unavailable = meta.story({
	beforeEach({ msw }) {
		msw.use(
			http.get(usageUrl, () =>
				HttpResponse.json(
					{ _tag: "InternalServerError", message: "Usage is unavailable." },
					{ status: 500 },
				),
			),
		);
	},
	play: async ({ canvas }) => {
		await expect(await canvas.findByRole("alert")).toBeInTheDocument();
		await expect(canvas.getByRole("button", { name: "Try again" })).toBeEnabled();
		await expect(canvas.getByRole("button", { name: "Previous month" })).toBeEnabled();
		await expect(canvas.queryByText("$94.20")).not.toBeInTheDocument();
	},
});
