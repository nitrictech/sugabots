import type { Bot } from "@sugabots/contracts";
import { expect, waitFor } from "storybook/test";
import preview from "#storybook/preview";
import {
	accountManager,
	growthDesk,
	leadResearcher,
	revenue,
	storyBots,
} from "@/shell/story-fixtures.test-support.ts";
import { appHandlers, chatPath, StoryApp, storyWorkspace } from "@/story-app.test-support.tsx";
import { BotsWithoutModelNotice } from "./BotsWithoutModelNotice.tsx";

const newBotChatPath = `/${storyWorkspace.slug}/bots/${growthDesk.handle}/new`;

/** A model the workspace no longer offers. */
const RETIRED_MODEL = "openai/gpt-4.1-mini";

/** The example workspace's bots, with each of `changes` made to the bot of that id. */
function botsWith(changes: Record<string, Partial<Bot>>): Bot[] {
	return storyBots.map((bot) => ({ ...bot, ...changes[bot.id] }));
}

const managedBySomebodyElse = {
	model: RETIRED_MODEL,
	permissions: { ...growthDesk.permissions, update: false },
};

const meta = preview.meta({
	title: "Product/BotsWithoutModelNotice",
	component: BotsWithoutModelNotice,
	parameters: { layout: "fullscreen" },
	args: { directChat: true, bots: [] },
	beforeEach({ msw }) {
		msw.use(...appHandlers({ bots: botsWith({ [growthDesk.id]: { model: null } }) }));
	},
	render: () => <StoryApp path={newBotChatPath} />,
});

/** BotWithoutModel tells a bot’s manager what lets it reply to a new chat. */
export const BotWithoutModel = meta.story({
	play: async ({ canvas }) => {
		await expect(await canvas.findByRole("link", { name: "Choose a model" })).toBeVisible();
	},
});

/** UnavailableModel tells a member who can't change the bot who can make it reply. */
export const UnavailableModel = meta.story({
	beforeEach({ msw }) {
		msw.use(
			...appHandlers({
				role: "editor",
				bots: botsWith({ [growthDesk.id]: managedBySomebodyElse }),
			}),
		);
	},
	play: async ({ canvas }) => {
		await expect(await canvas.findByText(/Ask a Bot Manager to choose another/)).toBeVisible();
	},
});

/** Above a phone's keyboard, the draft and the whole reason it can't be sent stay in view. */
export const AboveTheKeyboard = UnavailableModel.extend({
	globals: { viewport: { value: "iphone5", isRotated: false } },
	play: async ({ canvas, userEvent }) => {
		const notice = await canvas.findByRole("note");
		const draft = canvas.getByRole("textbox", { name: /^Message / });
		await userEvent.click(draft);
		await userEvent.paste("Can you give me an update on last week’s customer interviews?");
		const height = 280;
		document.documentElement.style.setProperty("--visible-height", `${height}px`);
		await waitFor(() => {
			const header = canvas.getByRole("link", { name: /^Back to/ }).getBoundingClientRect();
			const editor = draft.getBoundingClientRect();
			const reason = notice.getBoundingClientRect();
			// The reason sits above a new draft and below an existing chat's draft.
			const [first, second] = editor.top < reason.top ? [editor, reason] : [reason, editor];
			expect(first.top).toBeGreaterThanOrEqual(header.bottom);
			expect(second.top).toBeGreaterThan(first.bottom);
			expect(second.bottom).toBeLessThanOrEqual(height);
		});
	},
});

/** InAChatAboveTheKeyboard has less room, as a chat's header floats over the messages its composer sits on. */
export const InAChatAboveTheKeyboard = AboveTheKeyboard.extend({
	render: () => <StoryApp path={chatPath(growthDesk)} />,
});

/** SeveralBots names each bot once, with a link to those the member can change and whom to ask for the rest. */
export const SeveralBots = meta.story({
	beforeEach({ msw }) {
		msw.use(
			...appHandlers({
				role: "editor",
				bots: botsWith({
					[growthDesk.id]: { model: RETIRED_MODEL },
					[accountManager.id]: { model: null },
					[leadResearcher.id]: managedBySomebodyElse,
				}),
			}),
		);
	},
	render: () => <StoryApp path={`/${storyWorkspace.slug}/projects/${revenue.slug}/new`} />,
	play: async ({ canvas, userEvent }) => {
		await userEvent.click(await canvas.findByRole("textbox", { name: "Message Revenue" }));
		for (const bot of [growthDesk, accountManager, leadResearcher]) {
			await userEvent.paste(`@${bot.handle} `);
		}
		await expect(
			await canvas.findByRole("link", { name: `Choose a model for ${accountManager.name}` }),
		).toBeVisible();
		await expect(canvas.getByText(/Lead Researcher's model is unavailable/)).toBeVisible();
	},
});
