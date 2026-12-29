import { expect, screen, waitFor, within } from "storybook/test";
import preview from "#storybook/preview";
import { appHandlers, StoryApp, storyWorkspace } from "@/story-app.test-support.tsx";
import { navigationHandlers } from "./navigation-data.test-support.ts";
import { ProjectsDirectory } from "./ProjectsDirectory.tsx";
import { design, engineering, revenue } from "./story-fixtures.test-support.ts";

const meta = preview.meta({
	title: "Views/ProjectsDirectory",
	component: ProjectsDirectory,
	parameters: { layout: "fullscreen" },
	beforeEach({ msw }) {
		msw.use(...appHandlers());
	},
	render: () => <StoryApp path={`/${storyWorkspace.slug}/projects`} />,
});

/** Only projects with the same name show the last part of their address. */
export const WorkspaceDirectory = meta.story({
	globals: { viewport: { value: "desktop", isRotated: false } },
	beforeEach({ msw }) {
		msw.use(
			...appHandlers({
				projects: [
					{ ...revenue, visibility: "private", slug: "forecast", description: "Quarterly targets" },
					{ ...design, slug: "product-design" },
					{
						...engineering,
						name: design.name,
						slug: "brand-design",
						isMember: false,
						permissions: { ...engineering.permissions, join: true },
					},
				],
			}),
		);
	},
	play: async ({ canvas, userEvent }) => {
		const joined = within(await canvas.findByRole("list", { name: "Joined" }));
		await expect(joined.getByText("/product-design")).toBeVisible();
		await expect(joined.queryByText("/forecast")).toBeNull();
		await expect(canvas.getByText("/brand-design")).toBeVisible();

		const filter = canvas.getByRole("searchbox", { name: "Filter projects" });
		await userEvent.type(filter, "forecast");
		await waitFor(() => expect(canvas.queryByRole("list", { name: "To join" })).toBeNull());
		await expect(canvas.getByText("Quarterly targets")).toBeVisible();

		await userEvent.click(canvas.getByRole("button", { name: "Create or join a project" }));
		await userEvent.click(await screen.findByRole("menuitem", { name: "Join a project" }));
		await expect(await canvas.findByRole("button", { name: "Join Design" })).toBeVisible();
		await expect(filter).toHaveValue("");
	},
});

/** Pinning from the directory updates the sidebar without opening a project. */
export const PinProject = meta.story({
	beforeEach({ msw }) {
		msw.use(...navigationHandlers());
	},
	play: async ({ canvas, userEvent }) => {
		await userEvent.click(await canvas.findByRole("button", { name: "Pin Growth" }));
		const pinned = within(await canvas.findByRole("group", { name: "Pinned" }));
		await expect(await pinned.findByRole("link", { name: /^Growth Private/ })).toBeVisible();
		await expect(canvas.getByRole("button", { name: "Unpin Growth" })).toBeVisible();
	},
});
