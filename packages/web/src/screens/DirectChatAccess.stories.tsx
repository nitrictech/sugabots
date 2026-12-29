import type { DirectChatAccess, ToolCallPart } from "@sugabots/contracts";
import { HttpResponse, http } from "msw";
import { expect, waitFor, within } from "storybook/test";
import preview from "#storybook/preview";
import { growthDesk, revenue } from "@/shell/story-fixtures.test-support.ts";
import {
	appHandlers,
	chatPath,
	StoryApp,
	storyChatFor,
	storyMessage,
	storyWorkspace,
} from "@/story-app.test-support.tsx";

const endpoint = `${import.meta.env.VITE_API_URL}/projects/${growthDesk.defaultProjectId}/direct-chat-access`;
const meta = preview.meta({
	title: "Views/Direct chat access",
	parameters: { layout: "fullscreen" },
	render: () => <StoryApp path={`/${storyWorkspace.slug}/bots/${growthDesk.handle}/settings`} />,
	beforeEach({ msw }) {
		msw.use(
			...appHandlers(),
			http.put(endpoint, () => new HttpResponse(null, { status: 204 })),
		);
	},
});

/** Saving a choice for one project leaves the default alone and updates the summary beside Edit. */
export const Customize = meta.story({
	beforeEach({ msw }) {
		let settings: DirectChatAccess = { botRevision: 0, version: 0, default: "ask", projects: {} };
		msw.use(
			http.get(endpoint, () => HttpResponse.json({ botChanged: false, settings })),
			http.put(endpoint, async ({ request }) => {
				({ settings } = (await request.json()) as { settings: DirectChatAccess });
				return new HttpResponse(null, { status: 204 });
			}),
		);
	},
	play: async ({ canvas, canvasElement, userEvent }) => {
		const body = within(canvasElement.ownerDocument.body);
		const access = within(await canvas.findByRole("region", { name: "Access to your projects" }));
		await expect(await access.findByText("Ask by default")).toBeVisible();
		await userEvent.click(access.getByRole("button", { name: "Edit access to your projects" }));
		const dialog = within(await body.findByRole("dialog", { name: "Access to your projects" }));
		await userEvent.click(await dialog.findByRole("button", { name: /Customize by project/ }));
		await userEvent.click(dialog.getByRole("combobox", { name: "Read in Revenue" }));
		await userEvent.click(await body.findByRole("option", { name: "Allow" }));
		await expect(
			dialog.getByRole("combobox", { name: "Make changes in Revenue" }),
		).toHaveTextContent("Default (Ask)");
		await userEvent.click(dialog.getByRole("button", { name: "Save" }));
		await expect(await access.findByText("1 project customized")).toBeVisible();
		await expect(access.getByText("Ask by default")).toBeVisible();
		await expect(body.queryByRole("dialog")).not.toBeInTheDocument();
	},
});

/** The phone tabs must not push Project access out from under a tap while typing. */
export const WhileTypingOnAPhone = meta.story({
	globals: { viewport: { value: "iphone12" } },
	play: async ({ canvas, canvasElement, userEvent }) => {
		const draft = await canvas.findByRole("textbox", { name: "Message Growth Desk" });
		await userEvent.type(draft, "Check the renewal");
		const target = canvas.getByRole("button", { name: "Project access" });
		const { left, top, width, height } = target.getBoundingClientRect();
		const coords = { clientX: left + width / 2, clientY: top + height / 2 };
		const page = canvasElement.ownerDocument;
		await userEvent.pointer({ keys: "[MouseLeft>]", target, coords });
		const released = page.elementFromPoint(coords.clientX, coords.clientY);
		await userEvent.pointer({ keys: "[/MouseLeft]", target: released ?? page.body, coords });
		const dialog = await within(page.body).findByRole("dialog", { name: "Project access" });
		await waitFor(() => expect(dialog).toBeVisible());
		await expect(draft).toHaveTextContent("Check the renewal");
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
		await userEvent.click(
			await canvas.findByRole("button", { name: "Edit access to your projects" }),
		);
		const dialog = within(await body.findByRole("dialog", { name: "Access to your projects" }));
		await waitFor(() => expect(dialog.getByText(/model or instructions changed/)).toBeVisible());
		await userEvent.click(dialog.getByRole("button", { name: /Customize by project/ }));
		await expect(
			dialog.getByRole("combobox", { name: "Make changes in Revenue" }),
		).toHaveTextContent("Deny");
	},
});

/** Stricter access may remove a reply that used it, and saving it doesn't answer the request. */
export const FromARequest = meta.story({
	render: () => <StoryApp path={chatPath(growthDesk)} />,
	beforeEach({ msw }) {
		const at = "2026-09-18T09:00:00.000Z";
		const reply = storyMessage({
			id: "01",
			chatId: storyChatFor(growthDesk).id,
			by: growthDesk,
			text: "",
			at,
		});
		const request: ToolCallPart = {
			type: "tool_call",
			id: "0199a3a0-0000-7000-8000-000000000801",
			tool: "search_workspace",
			input: { query: "Northwind pricing" },
			output: null,
			status: "awaiting_approval",
			error: null,
			atOffset: 0,
			startedAt: at,
			finishedAt: null,
			approval: {
				id: "approval-1",
				status: "pending",
				approvers: "chat",
				decidedAt: null,
				decidedByName: null,
				projectAccess: {
					projects: revenue.name,
					botChanged: false,
					followsDirectChatSettings: true,
				},
			},
		};
		msw.use(
			...appHandlers({
				messages: { [growthDesk.id]: [{ ...reply, status: "writing", parts: [request] }] },
			}),
		);
	},
	play: async ({ canvas, canvasElement, userEvent }) => {
		const body = within(canvasElement.ownerDocument.body);
		await userEvent.click(await canvas.findByRole("button", { name: "Access to your projects" }));
		const dialog = within(await body.findByRole("dialog", { name: "Access to your projects" }));
		await userEvent.click(await dialog.findByRole("button", { name: "Deny" }));
		await expect(dialog.getByRole("alert")).toHaveTextContent(/may interrupt this reply/);
		await userEvent.click(dialog.getByRole("button", { name: "Save" }));
		await expect(await canvas.findByText(/still needs your answer/)).toBeVisible();
		await expect(body.queryByRole("dialog")).not.toBeInTheDocument();
		await expect(canvas.getByRole("button", { name: /^Allow:/ })).toBeEnabled();
		await expect(canvas.getByRole("button", { name: /^Deny:/ })).toBeEnabled();
	},
});
