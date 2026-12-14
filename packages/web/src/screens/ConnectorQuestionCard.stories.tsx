import type { AskedQuestion, ToolCallPart } from "@sugabots/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { delay, HttpResponse, http } from "msw";
import { useEffect, useState } from "react";
import { expect, fireEvent, fn, screen, waitFor } from "storybook/test";
import preview from "#storybook/preview";
import type { MarkedConnector } from "@/lib/connectors.ts";
import { storyApproval } from "@/shell/approval-story.test-support.ts";
import { appHandlers } from "@/story-app.test-support.tsx";
import { ChatQuestionCard, ConnectorQuestionCard } from "./ConnectorQuestionCard.tsx";

const PHONE = { viewport: { value: "galaxys9", isRotated: false } };

const linear: MarkedConnector = { name: "Linear", markId: "linear" };

const releaseForm: AskedQuestion = {
	id: "0199a3a0-0000-7000-8000-0000000000c1",
	askerId: "0199a3a0-0000-7000-8000-0000000000a1",
	askerName: "Rowan",
	message: "Which team should the new issue go to, and how urgent is it?",
	request: {
		mode: "form",
		form: {
			fields: [
				{
					name: "team",
					required: true,
					field: {
						kind: "choice",
						label: "Team",
						options: [
							{ value: "platform", label: "Platform" },
							{ value: "growth", label: "Growth" },
							{ value: "design", label: "Design" },
						],
					},
				},
				{
					name: "estimate",
					required: false,
					field: {
						kind: "number",
						label: "Estimate",
						description: "In points.",
						integer: true,
						minimum: 1,
					},
				},
				{
					name: "labels",
					required: false,
					field: {
						kind: "choices",
						label: "Labels",
						options: [
							{ value: "bug", label: "Bug" },
							{ value: "customer", label: "Customer reported" },
						],
					},
				},
				{ name: "due", required: false, field: { kind: "text", label: "Due", format: "date" } },
				{
					name: "notify",
					required: false,
					field: { kind: "boolean", label: "Tell the team in Slack", default: true },
				},
			],
		},
	},
	status: "pending",
	askedAt: "2026-12-11T09:00:00.000Z",
	settledAt: null,
};

const signIn: AskedQuestion = {
	...releaseForm,
	message: "Sign in to Linear so I can see your private teams.",
	request: { mode: "url", url: "https://linear.app/oauth/authorize?client_id=sugabots&state=4f2c" },
};

function asking(question: AskedQuestion): ToolCallPart {
	const { message: _, request: __, ...state } = question;
	return {
		type: "tool_call",
		id: "0199a3a0-0000-7000-8000-000000000001",
		tool: "linear__create_issue",
		input: { title: "Checkout times out" },
		output: null,
		status: "running",
		approval: null,
		question: state,
		error: null,
		atOffset: 0,
		startedAt: "2026-12-11T09:00:00.000Z",
		finishedAt: null,
	};
}

const API = import.meta.env.VITE_API_URL as string;

const answerUrl = (call: ToolCallPart) =>
	`${import.meta.env.VITE_API_URL}/tool-calls/${call.id}/question`;

const meta = preview.meta({
	title: "Product/ConnectorQuestionCard",
	component: ConnectorQuestionCard,
	tags: ["ai-generated"],
	args: {
		call: asking(releaseForm),
		question: releaseForm,
		chatId: "0199a3a0-0000-7000-8000-0000000000b2",
		connector: linear,
	},
	decorators: [
		function WithQueries(Story) {
			const [queryClient] = useState(
				() =>
					new QueryClient({
						defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
					}),
			);
			useEffect(() => () => queryClient.clear(), [queryClient]);
			return (
				<QueryClientProvider client={queryClient}>
					<div className="mx-auto max-w-md py-4">
						<Story />
					</div>
				</QueryClientProvider>
			);
		},
	],
});

/** A form a connector asks the member to fill in partway through a call, sent once it fills in as asked. */
export const Form = meta.story({
	loaders: [() => ({ sent: fn() })],
	beforeEach({ msw, args, loaded }) {
		msw.use(
			http.post(answerUrl(args.call), async ({ request }) => {
				loaded.sent(await request.json());
				return new HttpResponse(null, { status: 202 });
			}),
		);
	},
	play: async ({ canvas, loaded, userEvent }) => {
		await expect(canvas.getByText("Linear asks")).toBeInTheDocument();
		await userEvent.click(canvas.getByRole("button", { name: "Send" }));
		await expect(await canvas.findByRole("alert")).toHaveTextContent("Fill in Team.");
		await userEvent.click(canvas.getByRole("radio", { name: "Growth" }));
		await userEvent.type(canvas.getByLabelText("Estimate (optional)"), "3");
		await userEvent.click(canvas.getByRole("button", { name: "Send" }));
		// Sent, the answer stands: a choice can't change under it.
		const bug = canvas.getByRole("checkbox", { name: "Bug" });
		await userEvent.click(bug);
		await expect(bug).not.toBeChecked();
		await waitFor(() =>
			expect(loaded.sent).toHaveBeenCalledWith({
				questionId: releaseForm.id,
				answer: {
					action: "accept",
					content: { team: "growth", estimate: 3, notify: true },
				},
			}),
		);
		await expect(await canvas.findByRole("status")).toHaveTextContent("Answer sent");
	},
});

/** Declining a form tells the server, without sending anything filled in. */
export const DeclineForm = meta.story({
	loaders: [() => ({ sent: fn() })],
	beforeEach({ msw, args, loaded }) {
		msw.use(
			http.post(answerUrl(args.call), async ({ request }) => {
				loaded.sent(await request.json());
				return new HttpResponse(null, { status: 202 });
			}),
		);
	},
	play: async ({ canvas, loaded, userEvent }) => {
		await userEvent.click(canvas.getByRole("button", { name: "Decline" }));
		await waitFor(() =>
			expect(loaded.sent).toHaveBeenCalledWith({
				questionId: releaseForm.id,
				answer: { action: "decline" },
			}),
		);
	},
});

const meeting: AskedQuestion = {
	...releaseForm,
	id: "0199a3a0-0000-7000-8000-0000000000c3",
	message: "When should we meet, and where?",
	request: {
		mode: "form",
		form: {
			fields: [
				{
					name: "at",
					required: true,
					field: { kind: "text", label: "When", format: "date-time" },
				},
				{
					name: "room",
					required: true,
					field: {
						kind: "choice",
						label: "Room",
						options: [
							{ value: "atlas", label: "Atlas" },
							{ value: "birch", label: "Birch" },
							{ value: "cedar", label: "Cedar" },
							{ value: "delta", label: "Delta" },
							{ value: "elm", label: "Elm" },
						],
					},
				},
			],
		},
	},
};

/** A date and time picked on the member's clock is sent as the instant it names; many options become a list to pick from. */
export const DateTimeAndManyOptions = meta.story({
	args: { call: asking(meeting), question: meeting },
	loaders: [() => ({ sent: fn() })],
	beforeEach({ msw, args, loaded }) {
		msw.use(
			http.post(answerUrl(args.call), async ({ request }) => {
				loaded.sent(await request.json());
				return new HttpResponse(null, { status: 202 });
			}),
		);
	},
	play: async ({ canvas, loaded, userEvent }) => {
		fireEvent.change(canvas.getByLabelText("When"), { target: { value: "2026-12-11T09:30" } });
		await userEvent.click(canvas.getByRole("combobox", { name: "Room" }));
		await userEvent.click(await screen.findByRole("option", { name: "Delta" }));
		await userEvent.click(canvas.getByRole("button", { name: "Send" }));
		await waitFor(() =>
			expect(loaded.sent).toHaveBeenCalledWith({
				questionId: meeting.id,
				answer: {
					action: "accept",
					content: { at: new Date("2026-12-11T09:30").toISOString(), room: "delta" },
				},
			}),
		);
	},
});

/**
 * A page the connector sends the member to, such as a sign-in, shown in full
 * before it opens; once opened, Done takes focus and tells the server.
 */
export const Page = meta.story({
	args: { call: asking(signIn), question: signIn },
	loaders: [() => ({ sent: fn() })],
	beforeEach({ msw, args, loaded }) {
		msw.use(
			http.post(answerUrl(args.call), async ({ request }) => {
				loaded.sent(await request.json());
				return new HttpResponse(null, { status: 202 });
			}),
		);
	},
	play: async ({ canvas, loaded, userEvent }) => {
		await expect(canvas.getByRole("textbox", { name: "Page" })).toHaveValue(
			"https://linear.app/oauth/authorize?client_id=sugabots&state=4f2c",
		);
		await expect(canvas.getByText("Opens linear.app in a new tab.")).toBeInTheDocument();
		const open = canvas.getByRole("link", { name: "Open page" });
		await expect(open).toHaveAttribute(
			"href",
			signIn.request.mode === "url" ? signIn.request.url : "",
		);
		await expect(open).toHaveAttribute("rel", "noopener noreferrer");
		await expect(open).toHaveAttribute("target", "_blank");
		// The story stays put rather than open the page.
		open.addEventListener("click", (event) => event.preventDefault());
		await userEvent.click(open);
		const done = canvas.getByRole("button", { name: "Done" });
		await expect(done).toHaveFocus();
		await expect(canvas.getByRole("link", { name: "Open again" })).toBeInTheDocument();
		await userEvent.click(done);
		await waitFor(() =>
			expect(loaded.sent).toHaveBeenCalledWith({
				questionId: signIn.id,
				answer: { action: "accept" },
			}),
		);
	},
});

const details: AskedQuestion = {
	...releaseForm,
	id: "0199a3a0-0000-7000-8000-0000000000c4",
	message: "A few details for the issue.",
	request: {
		mode: "form",
		form: {
			fields: [
				{
					name: "points",
					required: true,
					field: { kind: "number", label: "Points", integer: true },
				},
				{
					name: "labels",
					required: false,
					field: {
						kind: "choices",
						label: "Labels",
						options: [
							{ value: "bug", label: "Bug" },
							{ value: "customer", label: "Customer reported" },
						],
					},
				},
				{ name: "urgent", required: false, field: { kind: "boolean", label: "Urgent" } },
			],
		},
	},
};

/**
 * A required number left empty is asked for, several choices are sent
 * together, and an optional yes or no left alone isn't sent; here with no
 * chat to read again, as on Approvals for a chat out of reach.
 */
export const NumbersChoicesAndUnanswered = meta.story({
	args: { call: asking(details), question: details, chatId: null },
	loaders: [() => ({ sent: fn() })],
	beforeEach({ msw, args, loaded }) {
		msw.use(
			http.post(answerUrl(args.call), async ({ request }) => {
				loaded.sent(await request.json());
				return new HttpResponse(null, { status: 202 });
			}),
		);
	},
	play: async ({ canvas, loaded, userEvent }) => {
		const points = canvas.getByLabelText("Points");
		await userEvent.click(canvas.getByRole("button", { name: "Send" }));
		await expect(await canvas.findByRole("alert")).toHaveTextContent("Fill in Points.");
		await userEvent.type(points, "5");
		await userEvent.click(canvas.getByRole("checkbox", { name: "Bug" }));
		await userEvent.click(canvas.getByRole("checkbox", { name: "Customer reported" }));
		await expect(canvas.getByRole("radio", { name: "Yes" })).not.toBeChecked();
		await expect(canvas.getByRole("radio", { name: "No" })).not.toBeChecked();
		await userEvent.click(canvas.getByRole("button", { name: "Send" }));
		await waitFor(() =>
			expect(loaded.sent).toHaveBeenCalledWith({
				questionId: details.id,
				answer: { action: "accept", content: { points: 5, labels: ["bug", "customer"] } },
			}),
		);
	},
});

/** An optional yes or no, once picked, is sent as picked. */
export const OptionalYesOrNoPicked = meta.story({
	args: { call: asking(details), question: details },
	loaders: [() => ({ sent: fn() })],
	beforeEach({ msw, args, loaded }) {
		msw.use(
			http.post(answerUrl(args.call), async ({ request }) => {
				loaded.sent(await request.json());
				return new HttpResponse(null, { status: 202 });
			}),
		);
	},
	play: async ({ canvas, loaded, userEvent }) => {
		await userEvent.type(canvas.getByLabelText("Points"), "2");
		await userEvent.click(canvas.getByRole("radio", { name: "No" }));
		await userEvent.click(canvas.getByRole("button", { name: "Send" }));
		await waitFor(() =>
			expect(loaded.sent).toHaveBeenCalledWith({
				questionId: details.id,
				answer: { action: "accept", content: { points: 2, urgent: false } },
			}),
		);
	},
});

/** The chat's card while the asker's approvals load, which is where the question's words come from. */
export const InChatLoading = meta.story({
	beforeEach({ msw }) {
		msw.use(
			http.get(`${API}/workspaces/:workspace/chats/approvals`, () => delay("infinite")),
			...appHandlers(),
		);
	},
	render: (args) => <ChatQuestionCard call={args.call} chatId={args.chatId ?? ""} />,
	play: async ({ canvas }) => {
		await expect(await canvas.findByText("Loading the question…")).toBeVisible();
	},
});

/** The chat's card when the asker's approvals can't be read, with a way to try again. */
export const InChatCantLoad = meta.story({
	beforeEach({ msw }) {
		msw.use(
			http.get(`${API}/workspaces/:workspace/chats/approvals`, () =>
				HttpResponse.json({ _tag: "ServiceUnavailable", message: "Down" }, { status: 503 }),
			),
			...appHandlers(),
		);
	},
	render: (args) => <ChatQuestionCard call={args.call} chatId={args.chatId ?? ""} />,
	play: async ({ canvas }) => {
		await expect(
			await canvas.findByText("The question couldn't be loaded.", undefined, { timeout: 5000 }),
		).toBeVisible();
		await expect(canvas.getByRole("button", { name: "Try again" })).toBeVisible();
	},
});

/** The chat's card once its answer is sent and the question leaves the asker's approvals: still there, sent. */
export const InChatAfterSending = meta.story({
	loaders: [() => ({ listedWithout: fn() })],
	beforeEach({ msw, args, loaded }) {
		let answered = false;
		msw.use(
			http.get(`${API}/workspaces/:workspace/chats/approvals`, () => {
				if (answered) loaded.listedWithout();
				return HttpResponse.json({
					waiting: answered ? [] : [{ ...storyApproval(args.call), question: args.question }],
					answered: [],
				});
			}),
			http.post(answerUrl(args.call), () => {
				answered = true;
				return new HttpResponse(null, { status: 202 });
			}),
			...appHandlers(),
		);
	},
	render: (args) => <ChatQuestionCard call={args.call} chatId={args.chatId ?? ""} />,
	play: async ({ canvas, loaded, userEvent }) => {
		await userEvent.click(await canvas.findByRole("radio", { name: "Growth" }));
		await userEvent.click(canvas.getByRole("button", { name: "Send" }));
		await waitFor(() => expect(loaded.listedWithout).toHaveBeenCalled());
		await expect(canvas.getByRole("button", { name: "Send" })).toBeDisabled();
		await expect(canvas.queryByText("Loading the question…")).toBeNull();
		await expect(canvas.getByRole("radio", { name: "Growth" })).toHaveAttribute(
			"aria-disabled",
			"true",
		);
	},
});

/** The chat's card for a question the asker's approvals no longer list, read again: it can't be answered. */
export const InChatNoLongerListed = meta.story({
	beforeEach({ msw }) {
		msw.use(
			http.get(`${API}/workspaces/:workspace/chats/approvals`, () =>
				HttpResponse.json({ waiting: [], answered: [] }),
			),
			...appHandlers(),
		);
	},
	render: (args) => <ChatQuestionCard call={args.call} chatId={args.chatId ?? ""} />,
	play: async ({ canvas }) => {
		await expect(await canvas.findByText("This question can no longer be answered.")).toBeVisible();
	},
});

/** The question closed before the answer reached it, as when its call ended. */
export const AlreadyClosed = meta.story({
	globals: PHONE,
	beforeEach({ msw, args }) {
		msw.use(
			http.post(answerUrl(args.call), () =>
				HttpResponse.json(
					{ _tag: "Conflict", message: "This question was already answered or has closed." },
					{ status: 409 },
				),
			),
		);
	},
	play: async ({ canvas, userEvent }) => {
		await userEvent.click(canvas.getByRole("button", { name: "Decline" }));
		await expect(await canvas.findByRole("alert")).toHaveTextContent(
			"This question was already answered or has closed.",
		);
	},
});
