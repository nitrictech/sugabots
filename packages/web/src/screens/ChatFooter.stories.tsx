import { expect } from "storybook/test";
import preview from "#storybook/preview";
import { archivedRevenue } from "@/shell/story-fixtures.test-support.ts";
import {
	appHandlers,
	StoryApp,
	storyProjectChatFor,
	storyWorkspace,
} from "@/story-app.test-support.tsx";
import { ArchivedProjectNotice } from "./ChatFooter.tsx";

const meta = preview.meta({
	title: "Views/Chat footer",
	component: ArchivedProjectNotice,
	tags: ["ai-generated"],
	parameters: { layout: "fullscreen" },
});

const chat = storyProjectChatFor(archivedRevenue);
const path = `/${storyWorkspace.slug}/projects/${archivedRevenue.slug}/${chat.id}`;

/** A project chat can be opened after archiving, with Unarchive in place of its composer. */
export const ArchivedProject = meta.story({
	args: { project: archivedRevenue },
	globals: { viewport: { value: "iphone12", isRotated: false } },
	beforeEach({ msw }) {
		msw.use(...appHandlers({ projects: [archivedRevenue] }));
	},
	render: () => <StoryApp path={path} />,
	play: async ({ canvas }) => {
		await expect(await canvas.findByText("This project is archived.")).toBeVisible();
		await expect(canvas.getByRole("button", { name: "Unarchive Revenue" })).toBeVisible();
		await expect(canvas.queryByRole("textbox", { name: /^Message / })).toBeNull();
	},
});
