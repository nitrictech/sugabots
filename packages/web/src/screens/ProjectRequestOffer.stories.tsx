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
const offerId = "0199a3a0-0000-7000-8000-000000000701";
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
			sent(params.projectId, await post.json());
			const chat = storyProjectChatFor(revenue);
			const message = storyMessage({ id: "e1", chatId: chat.id, by: "you", text: "Sent", at });
			return HttpResponse.json({ chat, message }, { status: 201 });
		}),
		...appHandlers({
			messages: {
				[growthDesk.id]: [
					{
						...storyMessage({ ...shown, text: "Here's a message you can send." }),
						parts: [
							{
								type: "tool_call",
								id: offerId,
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
							{ type: "text", text: "Here's a message you can send." },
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
		localStorage.clear();
		msw.use(...offering(stripeRequest, revenue.id));
		sent.mockClear();
	},
});

/** The member sends the bot's message to a bot that can help. */
export const Sent = meta.story({
	play: async ({ canvas, userEvent }) => {
		const offer = within(
			await canvas.findByRole("region", { name: `Ask ${leadResearcher.name} in Revenue` }),
		);
		await userEvent.click(offer.getByRole("button", { name: "Send" }));
		await waitFor(() =>
			expect(sent).toHaveBeenCalledExactlyOnceWith(revenue.id, {
				message: `@${leadResearcher.handle} What's our Stripe balance?`,
				retryKey: offerId,
				timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
				requires: { botId: leadResearcher.id, resource: stripeRequest.needs },
				fileCopies: [],
			}),
		);
	},
});

/** Rejecting it sends nothing and puts the card away. */
export const Rejected = meta.story({
	play: async ({ canvas, userEvent }) => {
		await userEvent.click(await canvas.findByRole("button", { name: "Reject" }));
		await canvas.findByText("Rejected.");
		await expect(canvas.queryByRole("button", { name: "Send" })).toBeNull();
		await expect(sent).not.toHaveBeenCalled();
	},
});

/** The project named isn't one of the member's, so there is nothing to send. */
export const ProjectUnclear = meta.story({
	beforeEach({ msw }) {
		msw.use(...offering({ ...stripeRequest, project: "Finance" }, revenue.id));
	},
	play: async ({ canvas }) => {
		await canvas.findByText(/it isn't clear which of your projects it's for/);
		await expect(canvas.queryByRole("button", { name: "Send" })).toBeNull();
	},
});

/** No bot in the project has access, so it can't be sent. */
export const NobodyCanHelp = meta.story({
	beforeEach({ msw }) {
		msw.use(...offering(stripeRequest, engineering.id));
	},
	play: async ({ canvas }) => {
		const offer = within(await canvas.findByRole("region", { name: "Send to Revenue" }));
		await offer.findByText(
			"No bot in Revenue has access to Stripe. A project Manager can give a bot access in project settings.",
		);
		await expect(offer.getByRole("link", { name: "Open project settings" })).toHaveAttribute(
			"href",
			expect.stringMatching(/\/revenue\/connectors$/),
		);
		await expect(offer.getByRole("button", { name: "Send" })).toBeDisabled();
	},
});

/** The file is sent as shown. One that changed since is shown again before it can be sent. */
export const SharesAFile = meta.story({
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
			...offering({ message: "Here's the plan.", files: [plan.fileId], project: "Revenue" }, ""),
		);
	},
	play: async ({ canvas, userEvent }) => {
		const offer = within(await canvas.findByRole("region", { name: "Send to Revenue" }));
		await offer.findByText("We launch in May.");
		await userEvent.click(offer.getByRole("button", { name: "Send" }));
		await offer.findByText("A file changed since you reviewed it");
		await offer.findByText("We launch in June.");
		await userEvent.click(offer.getByRole("button", { name: "Send" }));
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
