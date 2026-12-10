import type { LinkedComputer } from "@sugabots/contracts/linked-computers";
import { expect, screen } from "storybook/test";
import preview from "#storybook/preview";
import { chief, growthDesk, revenue, storyBots } from "@/shell/story-fixtures.test-support.ts";
import {
	appHandlers,
	chatPath,
	StoryApp,
	storyProjectChatFor,
	storyWorkspace,
} from "@/story-app.test-support.tsx";

/*
 * The foot of a chat: the composer, saying whom a message goes to, and under
 * it which bots will reply. While a bot that must reply has no model, it says
 * so and holds Send.
 */

const meta = preview.meta({
	title: "Product/Chat Footer",
	parameters: { layout: "fullscreen" },
});

/** ToABot is a bot's own chat: the composer names the chat, and Send waits for a message. */
export const ToABot = meta.story({
	beforeEach({ msw }) {
		msw.use(...appHandlers());
	},
	render: () => <StoryApp path={chatPath(growthDesk)} />,
	play: async ({ canvas, userEvent }) => {
		const composer = await canvas.findByRole("textbox", { name: /^Message / });
		await userEvent.type(composer, "Draft the pricing replies");
		await expect(composer).toHaveTextContent("Draft the pricing replies");
	},
});

/** BotWithoutAModel is a chat whose bot has no model yet: the composer says how to choose one. */
export const BotWithoutAModel = meta.story({
	beforeEach({ msw }) {
		msw.use(
			...appHandlers({
				bots: storyBots.map((bot) => (bot.id === growthDesk.id ? { ...bot, model: null } : bot)),
			}),
		);
	},
	render: () => <StoryApp path={chatPath(growthDesk)} />,
	play: async ({ canvas }) => {
		await expect(await canvas.findByRole("link", { name: "Choose a model" })).toBeVisible();
	},
});

/** InAProject is a project's chat, where a message goes to the project's lead bot unless it names others. */
export const InAProject = meta.story({
	beforeEach({ msw }) {
		msw.use(...appHandlers());
	},
	render: () => (
		<StoryApp
			path={`/${storyWorkspace.slug}/projects/${revenue.slug}/${storyProjectChatFor(revenue).id}`}
		/>
	),
	play: async ({ canvas }) => {
		await expect(await canvas.findByRole("textbox", { name: /^Message / })).toBeVisible();
	},
});

const studioLaptop: LinkedComputer = {
	id: "0199b2c0-0000-7000-8000-000000000201",
	name: "Studio MacBook Pro",
	platform: "darwin",
	online: true,
	lastSeenAt: "2026-12-09T09:00:00.000Z",
	createdAt: "2026-11-02T09:00:00.000Z",
};

const studioPc: LinkedComputer = {
	id: "0199b2c0-0000-7000-8000-000000000202",
	name: "studio-pc",
	platform: "win32",
	online: false,
	lastSeenAt: "2026-12-08T12:00:00.000Z",
	createdAt: "2026-10-14T09:00:00.000Z",
};

/** WithALinkedComputer is the viewer's personal bot's chat: under the composer, the computer it may use and whether it's online. */
export const WithALinkedComputer = meta.story({
	beforeEach({ msw }) {
		msw.use(...appHandlers({ linkedComputers: [studioLaptop], usingLinkedComputers: [chief.id] }));
	},
	render: () => <StoryApp path={chatPath(chief)} />,
	play: async ({ canvas }) => {
		await expect(
			await canvas.findByRole("button", { name: "Studio MacBook Pro, Online" }),
		).toBeVisible();
	},
});

/** WithLinkedComputers counts several, and names each in a menu. */
export const WithLinkedComputers = meta.story({
	beforeEach({ msw }) {
		msw.use(
			...appHandlers({
				linkedComputers: [studioLaptop, studioPc],
				usingLinkedComputers: [chief.id],
			}),
		);
	},
	render: () => <StoryApp path={chatPath(chief)} />,
	play: async ({ canvas, userEvent }) => {
		await userEvent.click(await canvas.findByRole("button", { name: "2 computers, 1 online" }));
		await expect(await screen.findByRole("menuitem", { name: "studio-pc, Offline" })).toBeVisible();
	},
});

/** WithoutLinkedComputerUse is a chat where the server says the bot may not use them: no chip, though the viewer has one. */
export const WithoutLinkedComputerUse = meta.story({
	beforeEach({ msw }) {
		msw.use(...appHandlers({ linkedComputers: [studioLaptop] }));
	},
	render: () => <StoryApp path={chatPath(chief)} />,
	play: async ({ canvas }) => {
		await canvas.findByRole("textbox", { name: /^Message / });
		await expect(
			canvas.queryByRole("button", { name: "Studio MacBook Pro, Online" }),
		).not.toBeInTheDocument();
	},
});
