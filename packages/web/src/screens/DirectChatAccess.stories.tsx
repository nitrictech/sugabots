import { HttpResponse, http } from "msw";
import { expect, fn, waitFor, within } from "storybook/test";
import preview from "#storybook/preview";
import { growthDesk, revenue } from "@/shell/story-fixtures.test-support.ts";
import { appHandlers, StoryApp, storyWorkspace } from "@/story-app.test-support.tsx";

const endpoint = `${import.meta.env.VITE_API_URL}/projects/${growthDesk.defaultProjectId}/direct-chat-access`;
const saved = fn();
const meta = preview.meta({
	title: "Views/Direct chat access",
	parameters: { layout: "fullscreen" },
	render: () => <StoryApp path={`/${storyWorkspace.slug}/bots/${growthDesk.handle}/new`} />,
	beforeEach({ msw }) {
		saved.mockClear();
		msw.use(
			...appHandlers(),
			http.get(endpoint, () =>
				HttpResponse.json({
					botChanged: false,
					settings: { botRevision: 0, version: 0, default: "ask", projects: {} },
				}),
			),
			http.put(endpoint, async ({ request }) => {
				saved(await request.json());
				return new HttpResponse(null, { status: 204 });
			}),
		);
	},
});

/** Changing permissions doesn't send the message in the composer. */
export const Customize = meta.story({
	play: async ({ canvas, canvasElement, userEvent }) => {
		const body = within(canvasElement.ownerDocument.body);
		const draft = await canvas.findByRole("textbox", { name: "Message Growth Desk" });
		await userEvent.type(draft, "How did we decide?");
		await userEvent.click(canvas.getByRole("button", { name: "Project access" }));
		const dialog = within(await body.findByRole("dialog", { name: "Project access" }));
		await userEvent.click(await dialog.findByRole("button", { name: /Customize by project/ }));
		await userEvent.click(dialog.getByRole("combobox", { name: "Read in Revenue" }));
		await userEvent.click(await body.findByRole("option", { name: "Allow" }));
		await expect(
			dialog.getByRole("combobox", { name: "Make changes in Revenue" }),
		).toHaveTextContent("Default (Ask)");
		await userEvent.click(dialog.getByRole("button", { name: "Save" }));
		await waitFor(() =>
			expect(saved).toHaveBeenCalledWith({
				settings: {
					botRevision: 0,
					version: 0,
					default: "ask",
					projects: { [revenue.id]: { read: "allow" } },
				},
			}),
		);
		await waitFor(() => expect(body.queryByRole("dialog")).not.toBeInTheDocument());
		await expect(draft).toHaveTextContent("How did we decide?");
	},
});

/** A new model or instructions require consent again. Denied changes stay denied. */
export const BotChanged = meta.story({
	beforeEach({ msw }) {
		msw.use(
			http.get(endpoint, () =>
				HttpResponse.json({
					botChanged: true,
					settings: {
						botRevision: 1,
						version: 1,
						default: "ask",
						projects: { [revenue.id]: { change: "deny" } },
					},
				}),
			),
		);
	},
	play: async ({ canvas, canvasElement, userEvent }) => {
		const body = within(canvasElement.ownerDocument.body);
		await userEvent.click(await canvas.findByRole("button", { name: "Project access" }));
		const dialog = within(await body.findByRole("dialog", { name: "Project access" }));
		await waitFor(() => expect(dialog.getByText(/model or instructions changed/)).toBeVisible());
		await userEvent.click(dialog.getByRole("button", { name: /Customize by project/ }));
		await expect(
			dialog.getByRole("combobox", { name: "Make changes in Revenue" }),
		).toHaveTextContent("Deny");
	},
});
