import { expect, screen, within } from "storybook/test";
import preview from "#storybook/preview";
import { chief, growthDesk, oncall, storyBots } from "@/shell/story-fixtures.test-support.ts";
import {
	appHandlers,
	StoryApp,
	storyChatFor,
	storyMember,
	storySecondChatFor,
	storyWorkspace,
} from "@/story-app.test-support.tsx";

const meta = preview.meta({
	title: "Views/WorkspaceHome",
	parameters: { layout: "fullscreen" },
	tags: ["ai-generated"],
});

/**
 * Where the workspace opens: a new chat with the member's first pinned bot,
 * and a picker for any other bot they can talk to, pinned ones first.
 */
export const NewChat = meta.story({
	beforeEach({ msw }) {
		msw.use(
			...appHandlers({
				bots: storyBots.map((bot) => (bot.name === "On-call" ? { ...bot, pinned: false } : bot)),
			}),
		);
	},
	render: () => <StoryApp path={`/${storyWorkspace.slug}`} />,
	play: async ({ canvas, userEvent }) => {
		const picker = await canvas.findByRole("combobox", { name: "Bot: Chief" });
		await expect(picker).toBeVisible();
		await expect(canvas.getByRole("link", { name: "Home" })).toHaveAttribute(
			"aria-current",
			"page",
		);
		await expect(canvas.getByText("Private chat")).toBeVisible();
		await userEvent.click(picker);
		await userEvent.type(await screen.findByRole("combobox", { name: "Search bots" }), "call");
		await expect(screen.queryByRole("option", { name: /^Chief/ })).not.toBeInTheDocument();
		await userEvent.keyboard("{Enter}");
		await expect(picker).toHaveTextContent("On-call");
		await expect(canvas.getByRole("textbox", { name: "Message On-call" })).toBeVisible();
	},
});

/** A member without a bot can start one or browse projects. */
export const NoBots = meta.story({
	beforeEach({ msw }) {
		msw.use(...appHandlers({ bots: [] }));
	},
	render: () => <StoryApp path={`/${storyWorkspace.slug}`} />,
	play: async ({ canvas }) => {
		const page = within(await canvas.findByRole("main"));
		await expect(await page.findByRole("heading", { name: "No bots yet" })).toBeVisible();
		await expect(page.getByRole("button", { name: "New bot" })).toBeVisible();
		await expect(page.getByRole("link", { name: "Browse projects" })).toHaveAttribute(
			"href",
			`/${storyWorkspace.slug}/projects`,
		);
	},
});

/** Home resumes only chats that still appear in a history this member can read. */
export const RecentChats = meta.story({
	beforeEach({ msw }) {
		msw.use(
			...appHandlers({
				bots: storyBots.map((bot) =>
					bot.id === oncall.id
						? {
								...bot,
								permissions: {
									...bot.permissions,
									resources: { ...bot.permissions.resources, readHistory: false },
								},
							}
						: bot,
				),
			}),
		);
		const key = `sugabots-recent-chats:${storyMember.id}:${storyWorkspace.id}`;
		const recent = [storyChatFor(oncall), storySecondChatFor(chief), storyChatFor(growthDesk)];
		localStorage.setItem(
			key,
			JSON.stringify(recent.map(({ id, projectId }) => ({ chatId: id, projectId }))),
		);
		return () => localStorage.removeItem(key);
	},
	render: () => <StoryApp path={`/${storyWorkspace.slug}`} />,
	play: async ({ canvas }) => {
		const recent = within(await canvas.findByRole("list", { name: "Recent chats" }));
		await expect(recent.getAllByRole("link")).toHaveLength(1);
		await expect(recent.getByRole("link")).toHaveTextContent(storyChatFor(growthDesk).title);
	},
});

/** A workspace without an enabled model has one setup action beside the draft. */
export const NoModelsOnPhone = meta.story({
	globals: { viewport: { value: "iphone5", isRotated: false } },
	beforeEach({ msw }) {
		msw.use(...appHandlers({ models: [] }));
	},
	render: () => <StoryApp path={`/${storyWorkspace.slug}`} />,
	play: async ({ canvas }) => {
		const action = await canvas.findByRole("link", { name: "Turn on a model" });
		await expect(action).toBeVisible();
		await expect(action.getBoundingClientRect().bottom).toBeLessThan(
			canvas.getByRole("navigation", { name: "Tabs" }).getBoundingClientRect().top,
		);
	},
});

/** A tap must reach Models even when leaving the draft brings the phone tabs back. */
export const OpenModelsWhileTyping = NoModelsOnPhone.extend({
	play: async ({ canvas, userEvent }) => {
		const action = await canvas.findByRole("link", { name: "Turn on a model" });
		await userEvent.click(canvas.getByRole("textbox"));
		const { left, top, width, height } = action.getBoundingClientRect();
		const coords = { clientX: left + width / 2, clientY: top + height / 2 };
		await userEvent.pointer({ keys: "[MouseLeft>]", target: action, coords });
		const released = document.elementFromPoint(coords.clientX, coords.clientY);
		await userEvent.pointer({ keys: "[/MouseLeft]", target: released ?? document.body, coords });
		await expect(await canvas.findByRole("heading", { name: "Models" })).toBeVisible();
	},
});
