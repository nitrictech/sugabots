import type { AskedQuestion, ToolCallPart } from "@sugabots/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { HttpResponse, http } from "msw";
import { useEffect, useState } from "react";
import { expect, fn, waitFor } from "storybook/test";
import preview from "#storybook/preview";
import type { MarkedConnector } from "@/lib/connectors.ts";
import { ConnectorQuestionCard } from "./ConnectorQuestionCard.tsx";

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
				() => new QueryClient({ defaultOptions: { mutations: { retry: false } } }),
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
		await waitFor(() =>
			expect(loaded.sent).toHaveBeenCalledWith({
				questionId: releaseForm.id,
				answer: {
					action: "accept",
					content: { team: "growth", estimate: 3, notify: true },
				},
			}),
		);
	},
});

/** A page the connector sends the member to, such as a sign-in, shown in full before it opens. */
export const Page = meta.story({
	args: { call: asking(signIn), question: signIn },
	play: async ({ canvas }) => {
		await expect(canvas.getByRole("textbox", { name: "Page" })).toHaveValue(
			"https://linear.app/oauth/authorize?client_id=sugabots&state=4f2c",
		);
		await expect(canvas.getByText("Opens linear.app in a new tab.")).toBeInTheDocument();
		await expect(canvas.getByRole("link", { name: "Open page" })).toHaveAttribute(
			"rel",
			"noopener noreferrer",
		);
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
