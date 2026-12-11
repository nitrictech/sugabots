import { expect, screen, within } from "storybook/test";
import preview from "#storybook/preview";
import { storyBots } from "@/shell/story-fixtures.test-support.ts";
import { appHandlers, StoryApp, storyWorkspace } from "@/story-app.test-support.tsx";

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
		const picker = await canvas.findByRole("combobox", { name: "Bot" });
		await expect(picker.closest("h2")).toHaveTextContent("What can Chief help you with?");
		await userEvent.click(picker);
		await userEvent.type(await screen.findByRole("combobox", { name: "Find a bot" }), "call");
		await expect(screen.queryByRole("option", { name: "Chief" })).not.toBeInTheDocument();
		await userEvent.click(screen.getByRole("option", { name: "On-call" }));
		await expect(picker).toHaveTextContent("On-call");
		await expect(canvas.getByRole("textbox", { name: "Message On-call" })).toBeVisible();
	},
});

/**
 * Hovering the bot's face bursts the member's other bots out around it, each
 * named, and choosing one makes it the bot the chat starts with.
 */
export const BotWheel = meta.story({
	beforeEach({ msw }) {
		msw.use(...appHandlers({ bots: [...storyBots] }));
	},
	render: () => <StoryApp path={`/${storyWorkspace.slug}`} />,
	play: async ({ canvas, userEvent }) => {
		await userEvent.hover(await canvas.findByRole("button", { name: "Switch from Chief" }));
		const ring = canvas.getByRole("list", { name: "Your other bots" });
		await userEvent.click(within(ring).getByRole("button", { name: "On-call" }));
		await expect(canvas.getByRole("combobox", { name: "Bot" })).toHaveTextContent("On-call");
		await expect(canvas.getByRole("button", { name: "Switch from On-call" })).toBeVisible();
	},
});

/** A member who can talk to no bot is offered a new one. */
export const NoBots = meta.story({
	beforeEach({ msw }) {
		msw.use(...appHandlers({ bots: [] }));
	},
	render: () => <StoryApp path={`/${storyWorkspace.slug}`} />,
	play: async ({ canvas }) => {
		const title = await canvas.findByText("No bots yet");
		await expect(title).toBeVisible();
		const empty = title.closest<HTMLElement>("[data-slot=empty]");
		if (!empty) throw new Error("No empty state");
		await expect(within(empty).getByRole("button", { name: "New bot" })).toBeVisible();
	},
});
