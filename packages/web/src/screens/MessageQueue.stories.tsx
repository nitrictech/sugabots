import type { ChatDetails } from "@sugabots/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { expect, fn, within } from "storybook/test";
import preview from "#storybook/preview";
import { growthDesk } from "@/shell/story-fixtures.test-support.ts";
import { storyChatDetails } from "@/story-app.test-support.tsx";
import { ChatComposer } from "./ChatComposer.tsx";
import { MessageQueue } from "./MessageQueue.tsx";

const messages: NonNullable<ChatDetails["queuedMessages"]> = [
	{
		id: "0199a3a0-0000-7000-8000-0000000000d1",
		botIds: [growthDesk.id],
		revision: 1,
		paused: false,
		content: "Compare these figures with the forecast.",
		files: [
			{
				type: "file",
				id: "0199a3a0-0000-7000-8000-0000000000d3",
				name: "forecast.csv",
				contentType: "text/csv",
				size: 1846,
			},
		],
	},
	{
		id: "0199a3a0-0000-7000-8000-0000000000d2",
		botIds: [growthDesk.id],
		revision: 1,
		paused: false,
		content: "Draft a short update for the team.",
		files: [],
	},
];

const meta = preview.meta({
	title: "Product/Message queue",
	component: MessageQueue,
	args: {
		chat: storyChatDetails(growthDesk).chat,
		messages,
		ownReplies: new Map([[growthDesk.id, "0199a3a0-0000-7000-8000-0000000000d4"]]),
	},
	render: function Composer(args) {
		const [client] = useState(() => new QueryClient());
		const paused = args.messages[0]?.paused;
		const [draft, setDraft] = useState(paused ? "" : "Which campaign performed best?");
		return (
			<QueryClientProvider client={client}>
				<div className="mx-auto max-w-3xl">
					<ChatComposer
						label={`Message ${growthDesk.name}`}
						mentionable={[]}
						value={draft}
						onValueChange={setDraft}
						attachments={{ items: [], leftOut: 0, attach: fn(), remove: fn(), retry: fn() }}
						onSubmit={fn()}
						submitLabel={paused ? "Send message" : "Queue message"}
						queue={paused ? undefined : { onSteer: fn() }}
						notice={<MessageQueue {...args} />}
					/>
				</div>
			</QueryClientProvider>
		);
	},
});

/** Queued text and attachments stay above the next draft. */
export const Waiting = meta.story({
	play: async ({ canvas }) => {
		await expect(canvas.getByText("forecast.csv")).toBeVisible();
		await expect(canvas.getByRole("button", { name: "Queue message" })).toBeEnabled();
	},
});

/** An edit has its own draft and attachment list. */
export const Editing = meta.story({
	play: async ({ canvas, userEvent }) => {
		const first = canvas.getByRole("group", { name: "Queued message 1" });
		await userEvent.click(within(first).getByRole("button", { name: "Edit queued message" }));
		const dialog = await within(document.body).findByRole("dialog", {
			name: "Edit queued message",
		});
		await expect(within(dialog).getByRole("textbox", { name: "Message" })).toHaveValue(
			messages[0]?.content,
		);
	},
});

/** After an interruption the queue waits for the member to resume it. */
export const Paused = meta.story({
	args: { messages: messages.map((entry) => ({ ...entry, paused: true })), ownReplies: new Map() },
	play: async ({ canvas }) => {
		await expect(canvas.getByRole("button", { name: "Resume queue" })).toBeEnabled();
		await expect(canvas.queryByRole("button", { name: "Steer" })).toBeNull();
	},
});
