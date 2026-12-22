import type { ListedRun, ProjectChat, Run } from "@sugabots/contracts";
import { listedChat } from "@sugabots/contracts/testing";
import { delay, HttpResponse, http } from "msw";
import { expect, waitFor, within } from "storybook/test";
import preview from "#storybook/preview";
import { growthDesk } from "@/shell/story-fixtures.test-support.ts";
import {
	appHandlers,
	chatPath,
	StoryApp,
	storyChatFor,
	storySecondChatFor,
	storyWorkspace,
} from "@/story-app.test-support.tsx";

const API = import.meta.env.VITE_API_URL as string;

const pricing: ProjectChat = storyChatFor(growthDesk);
const followUps: ProjectChat = storySecondChatFor(growthDesk);
const approvalWaiting: ProjectChat = {
	...pricing,
	id: "0199a3a0-0000-7000-8000-00000000e001",
	title: "Send the Northwind quote",
	updatedAt: "2026-09-18T07:00:00.000Z",
};
const resolvedChat: ProjectChat = {
	...pricing,
	id: "0199a3a0-0000-7000-8000-00000000e002",
	title: "March refund report",
	resolvedAt: "2026-09-17T12:00:00.000Z",
	updatedAt: "2026-09-17T12:00:00.000Z",
};

const botPage = `/${storyWorkspace.slug}/bots/${growthDesk.handle}`;
const chatsOfGrowthDesk = `${API}/projects/${growthDesk.defaultProjectId}/chats`;

const meta = preview.meta({
	title: "Product/Owner Work",
	parameters: { layout: "fullscreen" },
	globals: { viewport: { value: "iphone12", isRotated: false } },
	render: () => <StoryApp path={botPage} />,
});

/** A chat waiting on the member stays among the open chats. Resolved work opens inline below them. */
export const Sorted = meta.story({
	globals: { viewport: { value: "iphone5", isRotated: false } },
	beforeEach({ msw }) {
		msw.use(
			http.get(chatsOfGrowthDesk, () =>
				HttpResponse.json({
					chats: [
						listedChat(pricing, { messageCount: 6 }),
						listedChat(followUps, { messageCount: 2 }),
						listedChat(approvalWaiting, { needsApproval: true }),
						listedChat(resolvedChat),
					],
					automations: [],
					runs: [],
				}),
			),
			...appHandlers(),
		);
	},
	play: async ({ canvas, userEvent }) => {
		const waiting = await canvas.findByRole("link", { name: /^Send the Northwind quote/ });
		await expect(waiting).toHaveTextContent(/Needs you to approve/);
		const needsYou = within(waiting).getByText("Needs you");
		await userEvent.hover(waiting);
		await expect(needsYou).toBeVisible();
		await userEvent.unhover(waiting);
		waiting.focus();
		await userEvent.tab();
		await expect(
			canvas.getByRole("button", { name: `Resolve: ${approvalWaiting.title}` }),
		).toHaveFocus();
		await expect(needsYou).toBeVisible();
		const pricingChat = canvas.getByRole("link", { name: new RegExp(`^${pricing.title}`) });
		await expect(within(pricingChat).getByText("6")).toBeVisible();
		await expect(pricingChat).toHaveAccessibleName(/Last activity.+6 messages/);
		const resolved = canvas.getByRole("button", { name: /^Resolved/ });
		await expect(resolved).toHaveAttribute("aria-expanded", "false");
		const resolvedLink = { name: new RegExp(`^${resolvedChat.title}`) };
		await expect(canvas.queryByRole("link", resolvedLink)).toBeNull();
		await userEvent.click(resolved);
		const report = canvas.getByRole("link", resolvedLink);
		report.scrollIntoView({ block: "end" });
		const tabs = canvas.getByRole("navigation", { name: "Tabs" });
		await expect(report.getBoundingClientRect().bottom).toBeLessThanOrEqual(
			tabs.getBoundingClientRect().top,
		);
	},
});

/** The last chat still scrolls clear of the tabs when a phone is on its side. */
export const OnItsSide = Sorted.extend({
	globals: { viewport: { value: "phoneOnItsSide", isRotated: false } },
});

/** Older chats open in the same column without disturbing resolved work. */
export const MoreChats = meta.story({
	globals: { viewport: { value: "desktop", isRotated: false } },
	beforeEach({ msw }) {
		const open = Array.from({ length: 23 }, (_, index) =>
			listedChat({
				...pricing,
				id: `0199a3a0-0000-7000-8000-00000000e1${String(index).padStart(2, "0")}`,
				title: `Refund request ${index + 1}`,
			}),
		);
		msw.use(
			http.get(chatsOfGrowthDesk, () =>
				HttpResponse.json({
					chats: [...open, listedChat(pricing), listedChat(resolvedChat)],
					automations: [],
					runs: [],
				}),
			),
			...appHandlers(),
		);
	},
	play: async ({ canvas, userEvent }) => {
		const chats = within(await canvas.findByRole("region", { name: "Chats" }));
		const toggle = chats.getByRole("button", { name: /^Chats\s*24$/ });
		await userEvent.click(toggle);
		await expect(toggle).toHaveAttribute("aria-expanded", "false");
		await userEvent.click(toggle);
		await expect(chats.getAllByRole("link")).toHaveLength(8);
		const last = { name: new RegExp(`^${pricing.title}`) };
		await expect(chats.queryByRole("link", last)).toBeNull();
		await userEvent.click(chats.getByRole("button", { name: /^Show \d+ more$/ }));
		await expect(chats.getAllByRole("link")).toHaveLength(24);
		await expect(chats.getByRole("link", last)).toBeVisible();
		await expect(canvas.getByRole("button", { name: /^Resolved/ })).toHaveAttribute(
			"aria-expanded",
			"false",
		);
		await userEvent.click(chats.getByRole("button", { name: "Show fewer" }));
		await expect(chats.queryByRole("link", last)).toBeNull();
	},
});

/** Opening an older chat by its link brings the selected row into view without Show more. */
export const LinkedOlderChat = MoreChats.extend({
	render: () => <StoryApp path={chatPath(growthDesk)} />,
	play: async ({ canvas }) => {
		const chats = within(await canvas.findByRole("region", { name: "Chats" }));
		const selected = await chats.findByRole("link", {
			name: new RegExp(`^${pricing.title}`),
			current: "page",
		});
		await waitFor(() => {
			const bounds = selected.getBoundingClientRect();
			expect(bounds.top).toBeGreaterThanOrEqual(0);
			expect(bounds.bottom).toBeLessThanOrEqual(window.innerHeight);
		});
	},
});

/** A run of Growth Desk's automation, as the runs list has it, ended `state`, and open unless `resolvedAt`. */
function runOf(
	id: string,
	state: Run["state"],
	posted: boolean,
	at: string,
	resolvedAt: string | null = null,
): ListedRun {
	return {
		id: `0199a3a0-0000-7000-8000-00000000f0${id}`,
		automationId: "0199a3a0-0000-7000-8000-00000000f000",
		workspaceId: storyWorkspace.id,
		botId: growthDesk.id,
		chatId: `0199a3a0-0000-7000-8000-00000000f1${id}`,
		rootChatId: "0199a3a0-0000-7000-8000-00000000f100",
		automationName: `Run ${id}`,
		instructions: "Check overnight outbound mail.",
		trigger: { kind: "routine", scheduledAt: at, acceptedAt: at },
		state,
		error: state === "failed" ? "Gmail refused the connection." : null,
		posted,
		acceptedAt: at,
		startedAt: at,
		finishedAt: state === "running" ? null : at,
		resolvedAt,
		lastMovedAt: at,
	};
}

/**
 * Unread runs open Automation runs. Resolved runs appear alongside
 * resolved chats in order of activity.
 */
export const Runs = meta.story({
	beforeEach({ msw }) {
		let runs = [
			runOf("06", "completed", true, "2026-09-18T09:00:00.000Z"),
			runOf("01", "running", false, "2026-09-18T08:00:00.000Z"),
			runOf("02", "failed", false, "2026-09-18T07:00:00.000Z"),
			runOf("03", "completed", true, "2026-09-18T06:00:00.000Z"),
			runOf("04", "completed", false, "2026-09-17T06:00:00.000Z"),
			{
				...runOf("05", "completed", true, "2026-09-16T06:00:00.000Z", "2026-09-18T09:00:00.000Z"),
				lastMovedAt: "2026-09-18T08:30:00.000Z",
			},
		];
		msw.use(
			http.get(chatsOfGrowthDesk, () =>
				HttpResponse.json({
					chats: [listedChat(resolvedChat, { lastMessageAt: "2026-09-17T12:00:00.000Z" })],
					automations: [],
					runs: [
						{
							chatId: runOf("06", "completed", true, "").chatId,
							unreadMessages: 1,
							needsApproval: false,
							mentionsYou: true,
						},
						{
							chatId: runOf("03", "completed", true, "").chatId,
							unreadMessages: 2,
							needsApproval: false,
							mentionsYou: false,
						},
					],
				}),
			),
			http.get(`${API}/projects/${growthDesk.defaultProjectId}/runs`, ({ request }) => {
				const resolution = new URL(request.url).searchParams.get("resolution");
				return HttpResponse.json({
					items: runs
						.filter((run) => !resolution || (run.resolvedAt === null) === (resolution === "open"))
						.toSorted((a, b) => b.lastMovedAt.localeCompare(a.lastMovedAt)),
					nextCursor: null,
				});
			}),
			http.put(`${API}/chats/:chatId/resolved`, async ({ params, request }) => {
				const { resolved } = (await request.json()) as { resolved: boolean };
				runs = runs.map((run) =>
					run.chatId === params.chatId
						? { ...run, resolvedAt: resolved ? "2026-09-18T10:00:00.000Z" : null }
						: run,
				);
				return new HttpResponse(null, { status: 204 });
			}),
			...appHandlers(),
		);
	},
	play: async ({ canvas, userEvent }) => {
		const row = (id: string) => canvas.findByRole("link", { name: new RegExp(`^Run ${id}`) });
		await expect(await row("06")).toHaveTextContent(/Needs you to reply$/);
		await expect(await row("01")).toHaveTextContent(/Running$/);
		await expect(await row("02")).toHaveTextContent(/Failed$/);
		const failed = await row("02");
		await userEvent.hover(failed);
		await expect(within(failed).getByText("Failed")).toBeVisible();
		await userEvent.unhover(failed);
		await expect(within(await row("01")).getByText("Running")).toBeVisible();
		for (const succeeded of ["03", "04"]) {
			await expect(await row(succeeded)).toHaveAccessibleName(/^Run 0[34] .+/);
		}

		const resolved = canvas.getByRole("button", { name: /^Resolved/ });
		await expect(canvas.queryByRole("link", { name: /^Run 05/ })).toBeNull();
		await userEvent.click(resolved);
		const newest = await row("05");
		const older = canvas.getByRole("link", { name: new RegExp(`^${resolvedChat.title}`) });
		await expect(
			Boolean(newest.compareDocumentPosition(older) & Node.DOCUMENT_POSITION_FOLLOWING),
		).toBe(true);

		// The two lists refresh independently. Wait for the run to leave each list.
		const reopen = { name: "Reopen: Run 05" };
		const resolve = { name: "Resolve: Run 05" };
		await userEvent.click(canvas.getByRole("button", reopen));
		await waitFor(() => expect(canvas.queryByRole("button", reopen)).toBeNull());
		await userEvent.click(await canvas.findByRole("button", resolve));
		await waitFor(() => expect(canvas.queryByRole("button", resolve)).toBeNull());
		await expect(await canvas.findByRole("button", reopen)).toBeEnabled();
	},
});

/** Long automation names leave room for Resolve and Reopen on a narrow phone. */
export const LongRunNames = meta.story({
	globals: { viewport: { value: "iphone5", isRotated: false } },
	beforeEach({ msw }) {
		const runs = [
			{
				...runOf("01", "completed", true, "2026-09-18T09:00:00.000Z"),
				automationName: "Weekly Blog Content Suggestions and Publishing Schedule",
			},
			{
				...runOf("02", "running", false, "2026-09-18T08:00:00.000Z"),
				automationName: "Weekly Customer Feedback Summary and Follow-ups",
			},
			{
				...runOf("03", "failed", false, "2026-09-18T07:00:00.000Z"),
				automationName: "Weekly Sales Report and Revenue Forecast by Product Line",
			},
			{
				...runOf("04", "completed", true, "2026-09-17T09:00:00.000Z", "2026-09-18T06:00:00.000Z"),
				automationName: "Last Week's Blog Content Suggestions and Publishing Schedule",
			},
		];
		msw.use(
			http.get(chatsOfGrowthDesk, () =>
				HttpResponse.json({ chats: [], automations: [], runs: [] }),
			),
			http.get(`${API}/projects/${growthDesk.defaultProjectId}/runs`, ({ request }) => {
				const resolution = new URL(request.url).searchParams.get("resolution");
				return HttpResponse.json({
					items: runs.filter((run) => (run.resolvedAt === null) === (resolution === "open")),
					nextCursor: null,
				});
			}),
			...appHandlers(),
		);
	},
	play: async ({ canvas, userEvent }) => {
		const runs = await canvas.findByRole("button", { name: /^Automation runs/ });
		await expect(runs).toHaveAttribute("aria-expanded", "false");
		await userEvent.click(runs);
		await userEvent.click(await canvas.findByRole("button", { name: /^Resolved/ }));
		const runActions = () => canvas.getAllByRole("button", { name: /^(Resolve|Reopen):/ });
		await waitFor(() => expect(runActions()).toHaveLength(4));
		const resolved = within(canvas.getByRole("region", { name: "Resolved" })).getByRole("list");
		await expect(resolved.scrollWidth).toBe(resolved.clientWidth);
		for (const action of runActions()) {
			const title = action.getAttribute("aria-label")?.replace(/^(Resolve|Reopen): /, "");
			if (!title) throw new Error("A run action must name its automation.");
			const link = canvas.getByRole("link", { name: new RegExp(`^${title}`) });
			const name = within(link).getByText(title, { exact: true });
			link.focus();
			await expect(name.scrollWidth).toBeGreaterThan(name.clientWidth);
			await expect(name.getBoundingClientRect().right).toBeLessThan(
				action.getBoundingClientRect().left,
			);
			await expect(action.getBoundingClientRect().right).toBeLessThanOrEqual(
				resolved.getBoundingClientRect().right,
			);
			await userEvent.tab();
			await expect(action).toHaveFocus();
			await expect(name.getBoundingClientRect().right).toBeLessThan(
				action.getBoundingClientRect().left,
			);
		}
	},
});

/** The same long names and actions in the desktop sidebar. */
export const LongRunNamesInSidebar = LongRunNames.extend({
	globals: { viewport: { value: "desktop", isRotated: false } },
});

/** The list stays quiet until the chats load, even if the runs have already arrived. */
export const Loading = meta.story({
	beforeEach({ msw }) {
		msw.use(
			http.get(chatsOfGrowthDesk, () => delay("infinite")),
			...appHandlers(),
		);
	},
	play: async ({ canvas }) => {
		await expect(await canvas.findByRole("status", { name: "Loading chats" })).toHaveAttribute(
			"aria-busy",
			"true",
		);
		await expect(canvas.queryByText("No chats yet")).toBeNull();
		await expect(canvas.queryByRole("region", { name: "Automation runs" })).toBeNull();
	},
});

/** A bot nobody has talked to. */
export const NoChatsYet = meta.story({
	beforeEach({ msw }) {
		msw.use(
			http.get(chatsOfGrowthDesk, () =>
				HttpResponse.json({ chats: [], automations: [], runs: [] }),
			),
			...appHandlers(),
		);
	},
	play: async ({ canvas }) => {
		const page = await canvas.findByRole("region", { name: growthDesk.name });
		await expect(await within(page).findByText("No chats yet")).toBeVisible();
	},
});

/** A failed request leaves an explanation where the chats would be. */
export const CouldNotLoad = meta.story({
	beforeEach({ msw }) {
		msw.use(
			http.get(chatsOfGrowthDesk, () => new HttpResponse(null, { status: 500 })),
			...appHandlers(),
		);
	},
	play: async ({ canvas }) => {
		const page = await canvas.findByRole("region", { name: growthDesk.name });
		// The app retries a failure the API didn't mean before it shows it.
		await expect(
			await within(page).findByText("Couldn't load these chats.", {}, { timeout: 15_000 }),
		).toBeVisible();
	},
});
