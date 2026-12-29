import { expect, screen, within } from "storybook/test";
import preview from "#storybook/preview";
import {
	accountManager,
	chief,
	deputy,
	growthDesk,
	storyBots,
	tripPlanner,
} from "@/shell/story-fixtures.test-support.ts";
import { appHandlers, StoryApp, storyWorkspace } from "@/story-app.test-support.tsx";

/*
 * Home on a phone: the member's Personal Assistants, then the projects they
 * are in and their bots. `Views/Phone` shows the example workspace as it is.
 */

const meta = preview.meta({
	title: "Product/Mobile Home",
	parameters: { layout: "fullscreen" },
	globals: { viewport: { value: "iphone12", isRotated: false } },
	render: () => <StoryApp path={`/${storyWorkspace.slug}/home`} />,
});

/** TwoAssistants puts each of the member's Personal Assistants at the top, oldest first. */
export const TwoAssistants = meta.story({
	beforeEach({ msw }) {
		msw.use(...appHandlers({ bots: [...storyBots, deputy] }));
	},
	play: async ({ canvas }) => {
		const chief = await canvas.findByRole("link", { name: /^Chief/ });
		const second = canvas.getByRole("link", { name: /^Deputy/ });
		await expect(
			chief.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING,
		).toBeTruthy();
	},
});

/** Pinned bots retain their visibility labels for assistive technology. */
export const PinnedBotVisibility = meta.story({
	beforeEach({ msw }) {
		msw.use(
			...appHandlers({
				bots: [chief, growthDesk, { ...accountManager, visibility: "private" }, tripPlanner],
			}),
		);
	},
	play: async ({ canvas }) => {
		const bots = within(await canvas.findByRole("group", { name: "Pinned" }));
		await expect(
			await bots.findByRole("link", { name: /^Account Manager Restricted/ }),
		).toBeVisible();
		await expect(bots.getByRole("link", { name: /^Trip Planner Personal/ })).toBeVisible();
	},
});

/** More takes a member from Home to the bot directory without joining a project. */
export const More = meta.story({
	beforeEach({ msw }) {
		msw.use(...appHandlers({ projects: [] }));
	},
	play: async ({ canvas, userEvent }) => {
		await userEvent.click(await canvas.findByRole("button", { name: "More" }));
		await userEvent.click(await screen.findByRole("menuitem", { name: "Bots" }));
		await expect(await canvas.findByRole("heading", { level: 1, name: "Bots" })).toBeVisible();
	},
});

/** With no public projects to join, the plus button starts a new project directly. */
export const NoProjects = meta.story({
	beforeEach({ msw }) {
		msw.use(...appHandlers({ projects: [] }));
	},
	play: async ({ canvas }) => {
		const projects = await canvas.findByRole("group", { name: "Projects" });
		await expect(await within(projects).findByText("No projects joined yet")).toBeVisible();
		await expect(within(projects).getByRole("button", { name: "New project" })).toBeVisible();
	},
});

/** Unpinned bots remain reachable in Bots, including those beyond the first three. */
export const NothingPinned = meta.story({
	beforeEach({ msw }) {
		msw.use(
			...appHandlers({
				bots: storyBots.map((bot) => (bot.assistant ? bot : { ...bot, pinned: false })),
			}),
		);
	},
	play: async ({ canvas }) => {
		const bots = await canvas.findByRole("group", { name: "Bots" });
		await expect(within(bots).getByRole("link", { name: growthDesk.name })).toBeVisible();
		await expect(within(bots).getByRole("button", { name: "Show 2 more" })).toBeVisible();
	},
});
