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
		const picker = await canvas.findByRole("combobox", { name: /^Bot: / });
		await expect(picker.closest("h2")).toHaveTextContent("What can Chief help you with?");
		await userEvent.click(picker);
		await userEvent.type(await screen.findByRole("combobox", { name: "Search bots" }), "call");
		await expect(screen.queryByRole("option", { name: /^Chief/ })).not.toBeInTheDocument();
		await userEvent.click(screen.getByRole("option", { name: /^On-call/ }));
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
