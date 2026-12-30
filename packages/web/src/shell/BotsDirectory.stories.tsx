import { expect, waitFor, within } from "storybook/test";
import preview from "#storybook/preview";
import { appHandlers, StoryApp, storyWorkspace } from "@/story-app.test-support.tsx";
import { BotsDirectory } from "./BotsDirectory.tsx";
import { navigationHandlers } from "./navigation-data.test-support.ts";
import {
	chief,
	deputy,
	growthDesk,
	leadResearcher,
	storyBots,
	tripPlanner,
} from "./story-fixtures.test-support.ts";

const meta = preview.meta({
	title: "Views/BotsDirectory",
	component: BotsDirectory,
	parameters: { layout: "fullscreen" },
	beforeEach({ msw }) {
		msw.use(...appHandlers());
	},
	render: () => <StoryApp path={`/${storyWorkspace.slug}/bots`} />,
});

/** Personal bots stay under Yours. Bots the member can't talk to have no pin. */
export const WorkspaceDirectory = meta.story({
	beforeEach({ msw }) {
		msw.use(
			...appHandlers({
				bots: [
					chief,
					{ ...tripPlanner, description: "Plan an itinerary and compare travel options." },
					{
						...growthDesk,
						pinned: false,
						permissions: { ...growthDesk.permissions, talk: false },
					},
				],
			}),
		);
	},
	play: async ({ canvas }) => {
		const yours = within(await canvas.findByRole("list", { name: "Yours" }));
		await expect(yours.getByText("@trip-planner")).toBeVisible();
		const workspace = within(canvas.getByRole("list", { name: "In this workspace" }));
		await expect(workspace.getByText("@growth-desk")).toBeVisible();
		await expect(workspace.queryByRole("button", { name: "Pin Growth Desk" })).toBeNull();
	},
});

/** A reused handle must still lead to the original bot's private history. */
export const PastChats = meta.story({
	beforeEach({ msw }) {
		msw.use(
			...appHandlers({
				bots: [
					growthDesk,
					{
						...leadResearcher,
						deleted: true,
						name: growthDesk.name,
						handle: growthDesk.handle,
						pinned: false,
						permissions: { ...leadResearcher.permissions, talk: false },
					},
				],
			}),
		);
	},
	play: async ({ canvas, userEvent }) => {
		await userEvent.type(await canvas.findByRole("searchbox", { name: "Filter bots" }), "@growth");
		const past = within(await canvas.findByRole("list", { name: "Past chats" }));
		await expect(past.getByRole("link", { name: /Deleted bot/ })).toHaveAttribute(
			"href",
			`/${storyWorkspace.slug}/bots/~${leadResearcher.id}`,
		);
		const active = within(canvas.getByRole("list", { name: "In this workspace" }));
		await expect(active.getByRole("link")).toHaveAttribute(
			"href",
			`/${storyWorkspace.slug}/bots/${growthDesk.handle}`,
		);
	},
});

/** Filtering by handle keeps the matching bot available to pin from a phone. */
export const FilterByHandle = meta.story({
	globals: { viewport: { value: "iphone12", isRotated: false } },
	beforeEach({ msw }) {
		msw.use(...navigationHandlers());
	},
	play: async ({ canvas, userEvent }) => {
		const filter = await canvas.findByRole("searchbox", { name: "Filter bots" });
		await userEvent.type(filter, "@scout");
		await waitFor(() => expect(canvas.queryByText("@piper")).toBeNull());
		await userEvent.click(canvas.getByRole("button", { name: "Pin Scout" }));
		await expect(await canvas.findByRole("button", { name: "Unpin Scout" })).toBeVisible();
		await expect(filter).toHaveValue("@scout");
	},
});

/** Several Personal Assistants: the member's own lead the directory, oldest first, under Yours. */
export const SeveralAssistants = meta.story({
	beforeEach({ msw }) {
		msw.use(...appHandlers({ bots: [deputy, ...storyBots] }));
	},
	play: async ({ canvas }) => {
		const yours = await canvas.findByRole("list", { name: "Yours" });
		const links = within(yours).getAllByRole("link");
		await expect(links).toHaveLength(2);
		await expect(links[0]).toHaveTextContent(chief.name);
		await expect(links[1]).toHaveTextContent(deputy.name);
	},
});
