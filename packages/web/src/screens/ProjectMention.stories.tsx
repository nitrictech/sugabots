import { HttpResponse, http } from "msw";
import { expect } from "storybook/test";
import preview from "#storybook/preview";
import { writeStored } from "@/lib/browser-storage.ts";
import { draftKey } from "@/lib/chat-draft.ts";
import { CONTRIBUTOR_IN_PROJECT } from "@/projects.test-support.ts";
import { linearHandler, revenue } from "@/shell/story-fixtures.test-support.ts";
import { appHandlers, StoryApp, storyMember, storyWorkspace } from "@/story-app.test-support.tsx";

const api = import.meta.env.VITE_API_URL;
const meta = preview.meta({
	title: "Views/Project Mention",
	tags: ["ai-generated"],
	parameters: { layout: "fullscreen" },
	render: () => <StoryApp path={`/${storyWorkspace.slug}/projects/${revenue.slug}/new`} />,
	beforeEach({ msw }) {
		msw.use(...appHandlers());
		const key = draftKey(storyMember.id, `new:${revenue.id}`);
		writeStored(key, null);
		return () => writeStored(key, null);
	},
});

/** A member can already find this Public project. The sender chooses what to share. */
export const PublicProject = meta.story({
	beforeEach({ msw }) {
		msw.use(
			http.get(`${api}/workspaces/:workspace/memberships`, () =>
				HttpResponse.json([
					{
						id: "0199a3a0-0000-7000-8000-0000000000d2",
						role: "member",
						handle: "rae",
						member: {
							id: "0199a3a0-0000-7000-8000-000000000042",
							name: "Rae Park",
							image: null,
							email: "rae@example.com",
						},
						joinedAt: "2026-09-02T00:00:00.000Z",
					},
				]),
			),
		);
	},
	play: async ({ canvas, userEvent }) => {
		await userEvent.click(await canvas.findByRole("textbox", { name: "Message Revenue" }));
		await userEvent.paste("Please check the quote, @ra");
		await userEvent.click(await canvas.findByRole("option", { name: /Rae Park/ }));
		await expect(canvas.queryByRole("listbox")).toBeNull();
		await expect(
			await canvas.findByRole("button", { name: "Add Rae Park to Revenue" }),
		).toBeEnabled();
		await expect(canvas.getByRole("button", { name: "Let them know" })).toBeEnabled();
		await expect(canvas.getByRole("button", { name: "Start chat" })).toBeDisabled();
	},
});

/** A Contributor needs a Manager to add a Shared bot to a Private project. */
export const PrivateProject = meta.story({
	beforeEach({ msw }) {
		msw.use(
			...appHandlers({
				role: "editor",
				projects: [
					{
						...revenue,
						visibility: "private",
						permissions: { ...CONTRIBUTOR_IN_PROJECT, addMembersAndBots: false },
					},
				],
			}),
		);
	},
	play: async ({ canvas, userEvent }) => {
		await userEvent.click(await canvas.findByRole("textbox", { name: "Message Revenue" }));
		await userEvent.paste(`@${linearHandler.handle} please review the quote.`);
		await expect(await canvas.findByRole("button", { name: "Ask a Manager" })).toBeEnabled();
		await expect(canvas.queryByRole("button", { name: "Let them know" })).toBeNull();
		await expect(canvas.getByRole("button", { name: "Dismiss" })).toBeEnabled();
	},
});
