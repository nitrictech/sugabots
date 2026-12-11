import { expect, within } from "storybook/test";
import preview from "#storybook/preview";
import { appHandlers, StoryApp, storyWorkspace } from "@/story-app.test-support.tsx";
import { BotsDirectory } from "./BotsDirectory.tsx";
import { chief, deputy, storyBots } from "./story-fixtures.test-support.ts";

const meta = preview.meta({
	title: "Views/BotsDirectory",
	component: BotsDirectory,
	parameters: { layout: "fullscreen" },
	beforeEach({ msw }) {
		msw.use(...appHandlers());
	},
});

/** WorkspaceDirectory shows the bots the member can open. */
export const WorkspaceDirectory = meta.story({
	render: () => <StoryApp path={`/${storyWorkspace.slug}/bots`} />,
	play: async ({ canvas }) => {
		await expect(await canvas.findByRole("heading", { level: 1, name: "Bots" })).toBeVisible();
	},
});

/** Several Personal Assistants: the member's own lead the directory, oldest first, under Yours. */
export const SeveralAssistants = meta.story({
	beforeEach({ msw }) {
		msw.use(...appHandlers({ bots: [deputy, ...storyBots] }));
	},
	render: () => <StoryApp path={`/${storyWorkspace.slug}/bots`} />,
	play: async ({ canvas }) => {
		const yours = await canvas.findByRole("region", { name: "Yours" });
		const names = within(yours)
			.getAllByRole("link")
			.map((link) => link.textContent);
		await expect(names).toEqual([chief.name, deputy.name]);
	},
});
