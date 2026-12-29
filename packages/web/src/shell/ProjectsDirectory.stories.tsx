import { expect } from "storybook/test";
import preview from "#storybook/preview";
import { appHandlers, StoryApp, storyWorkspace } from "@/story-app.test-support.tsx";
import { ProjectsDirectory } from "./ProjectsDirectory.tsx";
import { design, engineering } from "./story-fixtures.test-support.ts";

const meta = preview.meta({
	title: "Views/ProjectsDirectory",
	component: ProjectsDirectory,
	tags: ["ai-generated"],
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

const openProject = {
	...engineering,
	description: "Release planning and support.",
	isMember: false,
	permissions: { ...engineering.permissions, join: true },
};

/** A member can find a project by purpose, even before joining it. */
export const FindAProject = meta.story({
	beforeEach({ msw }) {
		msw.use(
			...appHandlers({
				projects: [{ ...design, visibility: "private" }, openProject],
			}),
		);
	},
	render: () => <StoryApp path={`/${storyWorkspace.slug}/projects`} />,
	play: async ({ canvas, userEvent }) => {
		const filter = await canvas.findByRole("searchbox", { name: "Filter projects" });
		await userEvent.type(filter, "west");
		await expect(await canvas.findByText("No projects match “west”")).toBeVisible();
		await userEvent.clear(filter);
		await userEvent.type(filter, "release");
		await expect(await canvas.findByRole("button", { name: "Join Engineering" })).toBeVisible();
		await expect(canvas.queryByRole("list", { name: "Yours" })).toBeNull();
	},
});

const projectName = "InternationalAccessibilityAndLocalizationEngineering";

/** A project link shows the full name and both actions on a narrow phone. */
export const JoinOnAPhone = meta.story({
	globals: { viewport: { value: "mobile1" } },
	beforeEach({ msw }) {
		msw.use(...appHandlers({ projects: [{ ...openProject, name: projectName }] }));
	},
	render: () => <StoryApp path={`/${storyWorkspace.slug}/projects/${openProject.slug}`} />,
	play: async ({ canvas }) => {
		const heading = await canvas.findByRole("heading", { level: 1, name: projectName });
		const join = canvas.getByRole("button", { name: `Join ${projectName}` });
		const browse = canvas.getByRole("link", { name: "Browse projects" });
		for (const element of [heading, join, browse]) {
			const bounds = element.getBoundingClientRect();
			await expect(bounds.left).toBeGreaterThanOrEqual(0);
			await expect(bounds.right).toBeLessThanOrEqual(window.innerWidth);
		}
	},
});
