import type { UsageMonth, WorkspaceUsage } from "@sugabots/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { HttpResponse, http } from "msw";
import { type ReactNode, useEffect, useState } from "react";
import { expect, waitFor } from "storybook/test";
import preview from "#storybook/preview";
import { Surface } from "@/ui/primitives/surface.tsx";
import { UsageSettings } from "./UsageSettings.tsx";

const workspace = {
	id: "0199a3a0-0000-7000-8000-000000000001",
	name: "Suga Workspace",
	slug: "suga",
	timeZone: "UTC",
	setUpAt: "2026-09-01T00:00:00.000Z",
	createdAt: "2026-09-01T00:00:00.000Z",
};

const usageUrl = `${import.meta.env.VITE_API_URL}/workspaces/${workspace.id}/usage`;

/** The design's day-by-day shape, in dollars, for the days of September so far. */
const SEPTEMBER_DAYS = [
	1.9, 3.1, 2.6, 3.8, 3.5, 0.9, 0.6, 3.2, 4.4, 4.7, 4.1, 3.6, 1.0, 0.8, 3.7, 5.1, 5.6, 4.6, 4.9,
	1.4, 1.0, 4.3, 5.4, 6.0, 4.9,
];

const days = (month: UsageMonth, spent: readonly number[], length: number) =>
	Array.from({ length }, (_, index) => ({
		date: `${month}-${String(index + 1).padStart(2, "0")}`,
		usd: spent[index] ?? 0,
	}));

const september: WorkspaceUsage = {
	month: "2026-09",
	timeZone: "UTC",
	usd: 94.2,
	unknownCostRequests: 0,
	days: days("2026-09", SEPTEMBER_DAYS, 30),
	bots: [
		bot("Growth Desk", "green", "pill", 30.14),
		bot("Linear Handler", "orange", "square", 16.01),
		bot("Chief", "purple", "arc", 13.19),
		bot("Account Manager", "sky", "dot", 10.36),
		bot("Lead Researcher", "ice", "wink", 7.54),
		bot("On-call", "rose", "dot", 4.71),
		bot("Inbox Manager", "yellow", "pill", 3.77),
		bot("Scheduler", "teal", "square", 2.83),
	],
	models: [
		model("claude-sonnet-4-5", "Claude Sonnet", "Anthropic", "anthropic", 47.1),
		// The bots' $16.01 and the system bots' $5.65, together.
		model("claude-haiku-4-5", "Claude Haiku", "Anthropic", "anthropic", 21.66),
		model("gpt-5", "GPT-5", "OpenAI", "openai", 18.84),
		model("deepseek/deepseek-v3", "DeepSeek V3", "OpenRouter", "openrouter", 6.59),
		model(
			"anthropic/claude-haiku-4.5",
			"Anthropic: Claude Haiku 4.5",
			"OpenRouter",
			"openrouter",
			0.004,
		),
		model("qwen3.5:4b", "Qwen 3.5 4B", "Ollama", "ollama", 0),
	],
	systemBots: { usd: 5.65, unknownCostRequests: 0 },
	personalAssistants: { usd: 0, unknownCostRequests: 0 },
};

function bot(
	name: string,
	color: WorkspaceUsage["bots"][number]["color"],
	eyes: WorkspaceUsage["bots"][number]["eyes"],
	usd: number,
) {
	return {
		botId: `bot-${name}`,
		name,
		color,
		eyes,
		shape: "circle" as const,
		usd,
		unknownCostRequests: 0,
	};
}

function model(
	id: string,
	displayName: string,
	providerName: string,
	builtIn: WorkspaceUsage["models"][number]["builtIn"],
	usd: number,
) {
	return {
		model: id,
		displayName,
		providerName,
		builtIn,
		usd,
		unknownCostRequests: 0,
	};
}

const august: WorkspaceUsage = {
	...september,
	month: "2026-08",
	usd: 61.3,
	days: days("2026-08", SEPTEMBER_DAYS.toReversed(), 31),
};

/** Answers with `months` by the month asked for, and with nothing spent for any other. */
const answering = (...months: WorkspaceUsage[]) =>
	http.get(usageUrl, ({ request }) => {
		const asked = new URL(request.url).searchParams.get("month") ?? "";
		const found = months.find((usage) => usage.month === asked);
		return HttpResponse.json(found ?? noUsage(asked));
	});

const noUsage = (month: string): WorkspaceUsage => ({
	month,
	timeZone: "UTC",
	usd: 0,
	unknownCostRequests: 0,
	days: days(month, [], 30),
	bots: [],
	models: [],
	systemBots: { usd: 0, unknownCostRequests: 0 },
	personalAssistants: { usd: 0, unknownCostRequests: 0 },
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

/** Late on the 25th of September, so the last five days are still to come. */
const NOW = new Date("2026-09-25T20:00:00Z");

const meta = preview.meta({
	title: "Views/UsageSettings",
	component: UsageSettings,
	args: { headingLevel: 3, now: NOW },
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
		msw.use(
			http.get(`${import.meta.env.VITE_API_URL}/workspaces`, () => HttpResponse.json([workspace])),
			answering(september, august),
		);
	},
});

/**
 * The design's month: the total, a bar for each day so far, and the month by
 * bot, with the system bots last. The month still going can't be stepped past.
 */
export const ByBot = meta.story({
	play: async ({ canvas }) => {
		await expect(await canvas.findByText("$94.20")).toBeInTheDocument();
		await expect(canvas.getByText("Growth Desk")).toBeInTheDocument();
		await expect(canvas.getByText("System bots")).toBeInTheDocument();
		await expect(canvas.getByRole("button", { name: "Next month" })).toBeDisabled();
		await expect(
			canvas.getByText(
				"Estimated from each provider's published prices. Your provider bills you directly.",
			),
		).toBeInTheDocument();
	},
});

/**
 * Each day so far shows what it cost, on hover and on a tap. Days still to come
 * have nothing to show.
 */
export const DayCosts = meta.story({
	play: async ({ canvas, userEvent }) => {
		const chart = await canvas.findByRole("img", { name: /Daily spending/ });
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
		await userEvent.pointer(atDay(26));
		await waitFor(() => expect(canvas.queryByRole("status")).not.toBeInTheDocument());
		await userEvent.pointer({ ...atDay(16), keys: "[TouchA]" });
		await waitFor(() => expect(canvas.getByRole("status")).toHaveTextContent("16 Sep $5.10"));
	},
});

/**
 * By model, one line for each model through each provider, whoever asked it:
 * the same model through a gateway is a line of its own, and a local model
 * costs nothing.
 */
export const ByModel = meta.story({
	play: async ({ canvas, userEvent }) => {
		await userEvent.click(await canvas.findByRole("tab", { name: "Model" }));
		await expect(canvas.getByText("Claude Sonnet")).toBeInTheDocument();
		await expect(canvas.getByText("Qwen 3.5 4B")).toBeInTheDocument();
		await expect(canvas.getByText("$0.00")).toBeInTheDocument();
		await expect(canvas.getByText("$21.66")).toBeInTheDocument();
		await expect(canvas.getByText("Anthropic: Claude Haiku 4.5")).toBeInTheDocument();
		await expect(canvas.getByText("<$0.01")).toBeInTheDocument();
	},
});

/** A long bot name and a large total both fit on a narrow screen. */
export const LongName = meta.story({
	globals: { viewport: { value: "iphone5", isRotated: false } },
	beforeEach({ msw }) {
		const usd = 12564.19;
		msw.use(
			answering({
				...noUsage("2026-09"),
				usd,
				days: days("2026-09", [usd], 30),
				bots: [bot("NorthAmericaProductionWorkspaceAssistant", "green", "pill", usd)],
			}),
		);
	},
	play: async ({ canvas, canvasElement }) => {
		const name = await canvas.findByText("NorthAmericaProductionWorkspaceAssistant");
		await expect(name.scrollWidth).toBeLessThanOrEqual(name.clientWidth);
		await expect(canvasElement.scrollWidth).toBeLessThanOrEqual(canvasElement.clientWidth);
		await expect(canvas.getAllByText("$12,564.19")).toHaveLength(2);
	},
});

/** Stepping back a month reads that month instead, and it can be stepped forward again. */
export const EarlierMonth = meta.story({
	play: async ({ canvas, userEvent }) => {
		await userEvent.click(await canvas.findByRole("button", { name: "Previous month" }));
		await expect(await canvas.findByText("$61.30")).toBeInTheDocument();
		await expect(canvas.getByText("Aug 2026")).toBeInTheDocument();
		await expect(canvas.getByRole("button", { name: "Next month" })).toBeEnabled();
	},
});

/**
 * Some requests couldn't be priced, such as one to a model with no published
 * price. They are counted beneath the breakdown. A bot whose requests all
 * have an unknown cost is marked "Not priced".
 */
export const SomeUnknownCost = meta.story({
	beforeEach({ msw }) {
		msw.use(
			answering({
				...september,
				unknownCostRequests: 3,
				bots: [
					...september.bots,
					{ ...bot("Custom Provider", "teal", "wink", 0), unknownCostRequests: 3 },
				],
			}),
		);
	},
	play: async ({ canvas }) => {
		await expect(
			await canvas.findByText(
				"Estimated from each provider's published prices. 3 requests have an unknown cost and aren't included. Your provider bills you directly.",
			),
		).toBeInTheDocument();
		await expect(canvas.getByText("Not priced")).toBeInTheDocument();
	},
});

/** A month nothing was spent in says so, rather than showing an empty list. */
export const NoUsage = meta.story({
	beforeEach({ msw }) {
		msw.use(answering());
	},
	play: async ({ canvas }) => {
		await expect(
			await canvas.findByText("Nothing was spent in September 2026."),
		).toBeInTheDocument();
		await expect(canvas.getByText("$0.00")).toBeInTheDocument();
	},
});

/**
 * The month is the workspace's, not the viewer's: late on the 30th of
 * September in UTC is already October in a Sydney workspace.
 */
export const InWorkspaceTimeZone = meta.story({
	args: { now: new Date("2026-09-30T20:00:00Z") },
	beforeEach({ msw }) {
		msw.use(
			http.get(`${import.meta.env.VITE_API_URL}/workspaces`, () =>
				HttpResponse.json([{ ...workspace, timeZone: "Australia/Sydney" }]),
			),
			answering(),
		);
	},
	play: async ({ canvas }) => {
		await expect(await canvas.findByText("Nothing was spent in October 2026.")).toBeInTheDocument();
	},
});

/**
 * A workspace in a time zone this browser doesn't have still shows its
 * usage: this month and today are taken in UTC instead.
 */
export const TimeZoneUnknownToBrowser = meta.story({
	beforeEach({ msw }) {
		msw.use(
			http.get(`${import.meta.env.VITE_API_URL}/workspaces`, () =>
				HttpResponse.json([{ ...workspace, timeZone: "Mars/Olympus" }]),
			),
		);
	},
	play: async ({ canvas }) => {
		await expect(await canvas.findByText("$94.20")).toBeInTheDocument();
	},
});

/** The API can't be reached: the page says why, and shows no numbers. */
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
