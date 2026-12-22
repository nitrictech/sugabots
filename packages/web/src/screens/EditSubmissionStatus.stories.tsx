import { expect, fn, within } from "storybook/test";
import preview from "#storybook/preview";
import { Stack } from "@/ui/primitives/layout.tsx";
import { EditSubmissionStatus } from "./EditSubmissionStatus.tsx";

const instruction = "Shorten the introduction to two sentences.";
const request = {
	fileId: "0199a3a0-0000-7000-8000-000000000001",
	memberId: "0199a3a0-0000-7000-8000-000000000002",
	payload: {
		chatId: null,
		botId: "0199a3a0-0000-7000-8000-000000000003",
		instruction,
		message: instruction,
		retryKey: "0199a3a0-0000-7000-8000-000000000004",
	},
};
const failed = { ...request, error: "Couldn't reach Sugabots" };
const submissions = { startingChat: false, send: fn(), dismiss: fn() };

const meta = preview.meta({
	title: "Product/EditSubmissionStatus",
	component: EditSubmissionStatus,
	decorators: [
		(Story) => (
			<Stack gap={1} className="w-fit max-w-full">
				<Story />
			</Stack>
		),
	],
});

/** Retry sends the same edit request, including its original retry key. */
export const CouldNotSend = meta.story({
	args: { submissions: { ...submissions, entries: [failed] } },
	play: async ({ args, canvas, userEvent }) => {
		await expect(canvas.getByRole("alert")).toHaveTextContent(failed.error);
		const retry = canvas.getByRole("button", { name: "Retry" });
		await expect(retry).toHaveAccessibleDescription(`${instruction} ${failed.error}`);
		retry.focus();
		await userEvent.keyboard("{Enter}");
		await expect(args.submissions.send).toHaveBeenCalledWith(request.payload);
	},
});

/** A missing attachment needs a new upload before the member can resend. */
export const MissingAttachment = meta.story({
	args: {
		submissions: {
			...submissions,
			entries: [
				{
					...request,
					error: "Attach the files again and resend your instruction.",
					needsAttachments: true,
				},
			],
		},
	},
	play: async ({ args, canvas, userEvent }) => {
		await expect(canvas.queryByRole("button", { name: "Retry" })).toBeNull();
		await userEvent.click(canvas.getByRole("button", { name: "Dismiss" }));
		await expect(args.submissions.dismiss).toHaveBeenCalledWith(request.payload.retryKey);
	},
});

/** Only one request can start a new chat at a time. */
export const StartingAnotherChat = meta.story({
	args: {
		submissions: {
			...submissions,
			startingChat: true,
			entries: [
				failed,
				{
					...request,
					payload: {
						...request.payload,
						retryKey: "0199a3a0-0000-7000-8000-000000000005",
						instruction: "Check the total.",
						message: "Check the total.",
					},
				},
			],
		},
	},
	play: async ({ canvas }) => {
		const sending = canvas.getByRole("status");
		await expect(sending).toHaveTextContent("Sending…");
		await expect(within(sending).queryByRole("button")).toBeNull();
		await expect(canvas.getByRole("button", { name: "Retry" })).toBeDisabled();
		await expect(canvas.getByRole("button", { name: "Dismiss" })).toBeEnabled();
	},
});
