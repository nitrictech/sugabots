import { ASK_IN_PROJECT_TOOL, type ProjectRequest } from "@sugabots/contracts";
import { HttpResponse, http } from "msw";
import { expect, fn, waitFor, within } from "storybook/test";
import preview from "#storybook/preview";
import {
	engineering,
	growthDesk,
	leadResearcher,
	revenue,
} from "@/shell/story-fixtures.test-support.ts";
import {
	appHandlers,
	chatPath,
	StoryApp,
	storyChatFor,
	storyMessage,
	storyProjectChatFor,
} from "@/story-app.test-support.tsx";

const api = (path: string) => `${import.meta.env.VITE_API_URL}${path}`;
const at = "2026-09-18T06:01:00.000Z";
const stripeRequest: ProjectRequest = {
	message: "What's our Stripe balance?",
	needs: { kind: "connector", name: "Stripe" },
	project: "Revenue",
};
const plan = {
	status: "found",
	fileId: "0199a3a0-0000-7000-8000-000000000703",
	kind: "markdown",
	title: "Launch plan",
	version: 2,
	updatedAt: at,
	content: "We launch in May.",
	revision: "first",
};
const stripeId = "0199a3a0-0000-7000-8000-000000000702";
const sent = fn();

/** The direct chat with an offered request, where Lead Researcher may use Stripe in `ableIn`. */
function offering(request: ProjectRequest, ableIn: string) {
	const shown = { id: "f1", chatId: storyChatFor(growthDesk).id, by: growthDesk, at };
	return [
		http.get(api("/projects/:projectId/bots"), () =>
			HttpResponse.json([growthDesk, leadResearcher]),
		),
		http.get(api("/projects/:projectId/connectors"), () =>
			HttpResponse.json([{ id: stripeId, name: "Stripe", enabled: true, restricted: true }]),
		),
		http.get(api("/projects/:projectId/bot-connectors"), ({ params }) =>
			HttpResponse.json([
				{
					id: stripeId,
					name: "Stripe",
					kind: "mcp",
					url: null,
					addressRevision: 1,
					botId: leadResearcher.id,
					on: params.projectId === ableIn,
					addressChanged: false,
				},
			]),
		),
		http.post(api("/projects/:projectId/chats"), async ({ request: post, params }) => {
			const { retryKey: _, ...body } = (await post.json()) as Record<string, unknown>;
			sent(params.projectId, body);
			const chat = storyProjectChatFor(revenue);
			const message = storyMessage({ id: "e1", chatId: chat.id, by: "you", text: "Sent", at });
			return HttpResponse.json({ chat, message }, { status: 201 });
		}),
		...appHandlers({
			messages: {
				[growthDesk.id]: [
					{
						...storyMessage({ ...shown, text: "Review the draft below." }),
						parts: [
							{
								type: "tool_call",
								id: "0199a3a0-0000-7000-8000-000000000701",
								tool: ASK_IN_PROJECT_TOOL,
								input: request,
								output: null,
								status: "completed",
								error: null,
								approval: null,
								atOffset: 0,
								startedAt: at,
								finishedAt: at,
							},
							{ type: "text", text: "Review the draft below." },
						],
					},
				],
			},
		}),
	];
}

const meta = preview.meta({
	title: "Product/Project Request Offer",
	parameters: { layout: "fullscreen" },
	render: () => <StoryApp path={chatPath(growthDesk)} />,
	beforeEach({ msw }) {
		msw.use(...offering(stripeRequest, revenue.id));
		sent.mockClear();
	},
});

/** The member edits the draft and sends it to a bot that can help. */
export const ReviewedAndSent = meta.story({
	play: async ({ canvas, userEvent }) => {
		await userEvent.click(await canvas.findByRole("button", { name: "Ask in Revenue" }));
		const form = within(await canvas.findByRole("form", { name: "Ask in a project" }));
		await form.findByText(/Lead Researcher will reply\. Current and future members of Revenue/);
		await userEvent.type(form.getByLabelText("Message"), " Just the total.");
		await userEvent.click(form.getByRole("button", { name: "Send" }));
		await waitFor(() =>
			expect(sent).toHaveBeenCalledExactlyOnceWith(revenue.id, {
				message: `@${leadResearcher.handle} What's our Stripe balance? Just the total.`,
				requires: { botId: leadResearcher.id, resource: stripeRequest.needs },
				fileCopies: [],
			}),
		);
	},
});

/** No bot in the project has access, so the member can only choose another project or cancel. */
export const NobodyCanHelp = meta.story({
	beforeEach({ msw }) {
		msw.use(...offering(stripeRequest, engineering.id));
	},
	play: async ({ canvas, userEvent }) => {
		await userEvent.click(await canvas.findByRole("button", { name: "Ask in Revenue" }));
		const form = within(await canvas.findByRole("form", { name: "Ask in a project" }));
		await form.findByText(
			"No bot in Revenue has access to Stripe. A project Manager can give a bot access in project settings.",
		);
		await expect(form.getByRole("link", { name: "Open project settings" })).toHaveAttribute(
			"href",
			expect.stringMatching(/\/revenue\/connectors$/),
		);
		await expect(form.getByRole("button", { name: "Send" })).toBeDisabled();
		await userEvent.selectOptions(form.getByLabelText("Project"), engineering.id);
		await expect(form.getByRole("button", { name: "Send" })).toBeEnabled();
	},
});

/** Only a file the member ticks is shared, and a file that changed since needs another tick. */
export const SharesAReviewedFile = meta.story({
	beforeEach({ msw }) {
		let current = plan;
		msw.use(
			http.get(api("/files/:fileId/source"), () => HttpResponse.json(current)),
			http.post(api("/projects/:projectId/chats"), () => {
				if (current !== plan) return undefined;
				current = { ...plan, content: "We launch in June.", revision: "second" };
				const message = "A file changed since you reviewed it";
				return HttpResponse.json({ _tag: "Conflict", message }, { status: 409 });
			}),
			...offering({ message: "Here's the plan.", files: [plan.fileId] }, ""),
		);
	},
	play: async ({ canvas, userEvent }) => {
		await userEvent.click(await canvas.findByRole("button", { name: "Ask in a project" }));
		const form = within(await canvas.findByRole("form", { name: "Ask in a project" }));
		const share = await form.findByRole("checkbox", { name: "Share a copy of Launch plan" });
		const send = form.getByRole("button", { name: "Send" });
		await userEvent.click(share);
		// No project was named, so the member has to choose one.
		await expect(send).toBeDisabled();
		await userEvent.selectOptions(form.getByLabelText("Project"), revenue.id);
		await userEvent.click(send);
		await form.findByText("A file changed since you reviewed it");
		await waitFor(() => expect(share).not.toBeChecked());
		await userEvent.click(share);
		await userEvent.click(send);
		await waitFor(() =>
			expect(sent).toHaveBeenCalledExactlyOnceWith(
				revenue.id,
				expect.objectContaining({
					fileCopies: [{ fileId: plan.fileId, title: plan.title, revision: "second" }],
				}),
			),
		);
	},
});
