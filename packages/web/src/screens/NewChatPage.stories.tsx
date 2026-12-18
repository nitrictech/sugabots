import { BOT_NAME_MAX_LENGTH } from "@sugabots/contracts";
import { HttpResponse, http } from "msw";
import { expect, waitFor, within } from "storybook/test";
import preview from "#storybook/preview";
import { CHAT_NOT_STARTED } from "@/lib/chats.ts";
import {
	accountManager,
	growthDesk,
	leadResearcher,
	revenue,
} from "@/shell/story-fixtures.test-support.ts";
import { appHandlers, StoryApp, storyWorkspace } from "@/story-app.test-support.tsx";

const longDraft = "Please check the customer feedback and group it by theme. ".repeat(12);
const longNamedBots = [leadResearcher, growthDesk, accountManager].map((bot) => ({
	...bot,
	name: bot.name.replaceAll(" ", "").padEnd(BOT_NAME_MAX_LENGTH, "W"),
}));

const meta = preview.meta({
	title: "Views/New Chat Page",
	parameters: { layout: "fullscreen" },
	render: () => <StoryApp path={`/${storyWorkspace.slug}/bots/${growthDesk.handle}/new`} />,
	beforeEach({ msw }) {
		msw.use(...appHandlers());
	},
});

/** NewBotChat shows the empty composer where a member starts a chat with a bot. */
export const NewBotChat = meta.story({
	play: async ({ canvas }) => {
		await expect(await canvas.findByRole("textbox", { name: "Message Growth Desk" })).toBeVisible();
	},
});

/** Switching from Files to New chat keeps the bot's face and name in place. */
export const FromFiles = meta.story({
	beforeEach({ msw }) {
		msw.use(
			http.get(`${import.meta.env.VITE_API_URL}/projects/:projectId/files`, () =>
				HttpResponse.json([]),
			),
		);
	},
	render: () => <StoryApp path={`/${storyWorkspace.slug}/bots/${growthDesk.handle}/files`} />,
	play: async ({ canvas, userEvent }) => {
		const page = within(await canvas.findByRole("main"));
		const botPosition = () =>
			page.getByRole("link", { name: growthDesk.name }).getBoundingClientRect();
		await expect(
			await page.findByRole("heading", { level: 1, name: `No files from ${growthDesk.name} yet` }),
		).toBeVisible();
		const { left, top } = botPosition();
		await userEvent.click(await canvas.findByRole("link", { name: "New chat" }));
		await expect(await page.findByRole("heading", { level: 1, name: "New chat" })).toBeVisible();
		await expect(botPosition()).toMatchObject({ left, top });
	},
});

/** One long name wraps. Several share a summary while the full list remains accessible. */
export const LongReplyHintOnPhone = meta.story({
	globals: { viewport: { value: "iphone5", isRotated: false } },
	beforeEach({ msw }) {
		msw.use(...appHandlers({ bots: longNamedBots }));
	},
	render: () => <StoryApp path={`/${storyWorkspace.slug}/projects/${revenue.slug}/new`} />,
	play: async ({ canvas, userEvent }) => {
		const draft = await canvas.findByRole("textbox", { name: "Message Revenue" });
		await userEvent.click(draft);
		const height = 260;
		document.documentElement.style.setProperty("--visible-height", `${height}px`);
		const hint = await canvas.findByRole("status");
		for (const [index, bot] of longNamedBots.entries()) {
			await userEvent.paste(`@${bot.handle} `);
			const send = canvas.getByRole("button", { name: "Start chat" });
			await waitFor(() => {
				expect(hint).toHaveTextContent(bot.name);
				if (index > 0) expect(hint).toHaveTextContent(`and ${index} more will reply.`);
				expect(draft.scrollWidth).toBeLessThanOrEqual(draft.clientWidth);
				expect(hint.scrollWidth).toBeLessThanOrEqual(hint.clientWidth);
				expect(hint.getBoundingClientRect().right).toBeLessThanOrEqual(window.innerWidth);
				expect(hint.getBoundingClientRect().bottom).toBeLessThanOrEqual(height);
				expect(send.getBoundingClientRect().bottom).toBeLessThan(height);
			});
		}
	},
});

/** The keyboard can pan the page and shrink it while a long draft has focus. */
export const AboveTheKeyboard = meta.story({
	globals: { viewport: { value: "iphone12", isRotated: false } },
	play: async ({ canvas, userEvent }) => {
		const draft = await canvas.findByRole("textbox", { name: "Message Growth Desk" });
		const tabs = canvas.getByRole("navigation", { name: "Tabs" });
		await expect(draft.closest("form")?.getBoundingClientRect().bottom).toBeLessThan(
			tabs.getBoundingClientRect().top,
		);

		await userEvent.click(draft);
		await userEvent.paste(longDraft);
		const top = 48;
		const height = 340;
		document.documentElement.style.setProperty("--visible-top", `${top}px`);
		document.documentElement.style.setProperty("--visible-height", `${height}px`);
		await waitFor(() => {
			expect(draft.scrollHeight).toBeGreaterThan(draft.clientHeight);
			expect(draft.scrollTop + draft.clientHeight).toBeGreaterThanOrEqual(draft.scrollHeight - 1);
		});

		const back = canvas.getByRole("link", { name: "Back to Growth Desk" });
		const send = canvas.getByRole("button", { name: "Start chat" });
		await expect(back.getBoundingClientRect().top).toBeGreaterThanOrEqual(top);
		await expect(send.getBoundingClientRect().bottom).toBeLessThan(top + height - 12);
	},
});

/** The tabs can return before the keyboard closes, with a failed start under the draft. */
export const FailedStartOnPhone = meta.story({
	globals: { viewport: { value: "iphone5", isRotated: false } },
	beforeEach({ msw }) {
		msw.use(
			http.post(
				`${import.meta.env.VITE_API_URL}/projects/:projectId/chats`,
				() => new HttpResponse(null, { status: 503 }),
			),
		);
	},
	play: async ({ canvas, userEvent }) => {
		const draft = await canvas.findByRole("textbox", { name: "Message Growth Desk" });
		await userEvent.click(draft);
		await userEvent.paste(longDraft);
		document.documentElement.style.setProperty("--visible-height", "260px");
		await userEvent.click(canvas.getByRole("button", { name: "Start chat" }));
		const error = await canvas.findByText(CHAT_NOT_STARTED);
		await expect(draft).toHaveFocus();
		await userEvent.click(error);
		const tabs = await canvas.findByRole("navigation", { name: "Tabs" });
		await expect(error.getBoundingClientRect().bottom).toBeLessThan(
			tabs.getBoundingClientRect().top,
		);

		// A clipped top border can leave the text and buttons visible.
		const form = draft.closest("form");
		if (!form) throw new Error("Missing chat form");
		const { left, width, top } = form.getBoundingClientRect();
		await expect(document.elementFromPoint(left + width / 2, top + 0.5)?.closest("form")).toBe(
			form,
		);
	},
});
