import { expect, within } from "storybook/test";
import preview from "#storybook/preview";
import { appHandlers, StoryApp, storyWorkspace } from "@/story-app.test-support.tsx";
import { BotsDirectory } from "./BotsDirectory.tsx";
import { chief, deputy, storyBots, tripPlanner } from "./story-fixtures.test-support.ts";

const meta = preview.meta({
	title: "Views/BotsDirectory",
	component: BotsDirectory,
	tags: ["ai-generated"],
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
		const yours = await canvas.findByRole("list", { name: "Yours" });
		const links = within(yours).getAllByRole("link");
		await expect(links).toHaveLength(2);
		await expect(links[0]).toHaveTextContent(chief.name);
		await expect(links[1]).toHaveTextContent(deputy.name);
	},
});

/** A handle distinguishes bots with the same name, and clearing a filter restores both. */
export const MatchingNames = meta.story({
	beforeEach({ msw }) {
		msw.use(
			...appHandlers({
				bots: [
					...storyBots,
					{ ...tripPlanner, name: chief.name, description: "Books flights and hotels." },
				],
			}),
		);
	},
	render: () => <StoryApp path={`/${storyWorkspace.slug}/bots`} />,
	play: async ({ canvas, userEvent }) => {
		const filter = await canvas.findByRole("searchbox", { name: "Filter bots" });
		await userEvent.type(filter, "@trip-planner");
		const yours = within(canvas.getByRole("list", { name: "Yours" }));
		await expect(yours.getAllByRole("link")).toHaveLength(1);
		await expect(yours.getByRole("link")).toHaveTextContent("Books flights and hotels.");
		await userEvent.keyboard("{Escape}");
		await expect(await yours.findByText("@chief")).toBeVisible();
		await expect(yours.getByText("@trip-planner")).toBeVisible();
	},
});
