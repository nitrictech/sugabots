import { expect } from "storybook/test";
import preview from "#storybook/preview";
import { appHandlers, StoryApp, storyWorkspace } from "@/story-app.test-support.tsx";
import { ProjectsDirectory } from "./ProjectsDirectory.tsx";
import { archivedRevenue, engineering } from "./story-fixtures.test-support.ts";

const meta = preview.meta({
	title: "Views/ProjectsDirectory",
	component: ProjectsDirectory,
	parameters: { layout: "fullscreen" },
	beforeEach({ msw }) {
		msw.use(...appHandlers());
	},
});

/** WorkspaceDirectory shows the projects the member can open. */
export const WorkspaceDirectory = meta.story({
	render: () => <StoryApp path={`/${storyWorkspace.slug}/projects`} />,
	play: async ({ canvas }) => {
		await expect(await canvas.findByRole("heading", { level: 1, name: "Projects" })).toBeVisible();
	},
});

/** An archived project stays openable, with Unarchive and Delete in its row. */
export const WithArchivedProject = meta.story({
	tags: ["ai-generated"],
	globals: { viewport: { value: "iphone12", isRotated: false } },
	beforeEach({ msw }) {
		msw.use(...appHandlers({ projects: [engineering, archivedRevenue] }));
	},
	render: () => <StoryApp path={`/${storyWorkspace.slug}/projects`} />,
	play: async ({ canvas }) => {
		await expect(await canvas.findByRole("heading", { name: "Archived" })).toBeVisible();
		await expect(canvas.getByRole("link", { name: "Revenue" })).toHaveAttribute(
			"href",
			`/${storyWorkspace.slug}/projects/${archivedRevenue.slug}`,
		);
		await expect(canvas.getByRole("button", { name: "Unarchive Revenue" })).toBeVisible();
		await expect(canvas.getByRole("button", { name: "Delete Revenue" })).toBeVisible();
	},
});
