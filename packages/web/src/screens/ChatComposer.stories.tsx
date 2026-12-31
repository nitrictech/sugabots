import type { Participant } from "@sugabots/contracts";
import { testMember } from "@sugabots/contracts/testing";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { expect, fn, waitFor, within } from "storybook/test";
import preview from "#storybook/preview";
import type { ComposerAttachment } from "@/lib/composer-attachments.ts";
import { SessionContext } from "@/lib/session.ts";
import { growthDesk } from "@/shell/story-fixtures.test-support.ts";
import {
	acmeRequest,
	boardPackFailed,
	callRecordingTooLarge,
	installerRefused,
	invoicesAtLimit,
	pricingPageReady,
	pricingPageUploading,
} from "./attachment-story-fixtures.test-support.ts";
import { ChatComposer } from "./ChatComposer.tsx";
import { groupMentionsBy } from "./mentions.tsx";

/** Files attached in a fixed state, with spies for what the composer asks of them. */
function withFiles(items: readonly ComposerAttachment[], leftOut = 0) {
	return { items, leftOut, attach: fn(), remove: fn(), retry: fn() };
}

const issueTriager = {
	id: "0199a3a0-0000-7000-8000-000000000001",
	name: "Issue Triager",
	handle: "issue-triager",
	color: "green",
	eyes: "arc",
	shape: "circle",
} as const;

/** The workspace the bots are in, whose roster holds what each does. */
const workspace = {
	id: growthDesk.workspaceId,
	name: "Nitric",
	slug: "nitric",
	setUpAt: "2026-09-01T00:00:00.000Z",
};

const sam = testMember({ id: "0199a3a0-0000-7000-8000-000000000002", name: "Sam Rivera" });

/** Who is writing the draft: someone other than Sam, so `@here` would notify Sam. */
const WRITER_ID = "0199a3a0-0000-7000-8000-000000000004";
const writer = testMember({ id: WRITER_ID, name: "Rowan Ellis" });

const mentionable: Participant[] = [
	{ kind: "bot", ...issueTriager },
	{
		kind: "bot",
		id: "0199a3a0-0000-7000-8000-000000000003",
		name: "Linear Handler",
		handle: "linear-handler",
		color: "orange",
		eyes: "dot",
		shape: "circle",
	},
	sam,
];

const meta = preview.meta({
	title: "Product/ChatComposer",
	component: ChatComposer,
	tags: ["ai-generated"],
	args: {
		owner: { bot: growthDesk },
		label: "Message Growth Desk",
		value: "",
		onValueChange: fn(),
		onSubmit: fn(),
		submitLabel: "Send message",
		mentionable: [
			...mentionable,
			...groupMentionsBy({ kind: "member", id: WRITER_ID }, [sam], "project_chat"),
		],
		attachments: withFiles([]),
	},
	decorators: [
		(Story) => (
			<div className="mx-auto flex min-h-80 items-end py-4">
				<div className="w-full">
					<SessionContext value={{ user: writer, error: undefined, refresh: async () => {} }}>
						<Story />
					</SessionContext>
				</div>
			</div>
		),
	],
	render: function Composer(args) {
		const [value, setValue] = useState(args.value);
		useEffect(() => setValue(args.value), [args.value]);
		return (
			<ChatComposer
				{...args}
				value={value}
				onValueChange={(next) => {
					setValue(next);
					args.onValueChange(next);
				}}
			/>
		);
	},
});

/** Add and the empty message field share a vertical center. */
export const Empty = meta.story({
	play: async ({ canvas }) => {
		const add = canvas.getByRole("button", { name: "Add" }).getBoundingClientRect();
		const field = canvas.getByRole("textbox").getBoundingClientRect();
		await expect(field.top + field.height / 2).toBe(add.top + add.height / 2);
	},
});

/** Checking who can read a private draft leaves it intact and unsent. */
export const PrivateChatAccess = meta.story({
	args: { value: "Check these numbers" },
	play: async ({ canvas, userEvent, args }) => {
		const trigger = canvas.getByRole("button", { name: /Private chat.*Who can read/ });
		trigger.focus();
		await userEvent.keyboard("{Enter}");
		const page = within(document.body);
		const dialog = await page.findByRole("dialog", { name: "Private chat with Growth Desk" });
		await expect(dialog).toHaveAccessibleDescription(/Only you can open this chat/);
		await waitFor(() => expect(within(dialog).getByText(writer.name)).toBeVisible());
		await userEvent.keyboard("{Escape}");
		await waitFor(() => expect(trigger).toHaveFocus());
		await expect(canvas.getByRole("textbox")).toHaveTextContent("Check these numbers");
		await expect(args.onSubmit).not.toHaveBeenCalled();
	},
});

/** A new chat on a phone has room for the caret before typing and wraps the first message. */
export const NewChatOnPhone = meta.story({
	globals: { viewport: { value: "iphone12", isRotated: false } },
	args: { newChat: true },
	play: async ({ canvas, userEvent }) => {
		const input = canvas.getByRole("textbox", { name: "Message Growth Desk" });
		await userEvent.click(input);
		await expect(input).toHaveFocus();
		const { clientWidth, clientHeight } = input;
		await expect(clientWidth).toBeGreaterThan(0);

		await userEvent.keyboard(
			"Please summarize the customer feedback and group the requests by theme.",
		);
		await expect(input.clientWidth).toBe(clientWidth);
		await expect(input.clientHeight).toBeGreaterThan(clientHeight);
	},
});

/** Draft grows to fit a multi-line message instead of scrolling it out of sight. */
export const Draft = meta.story({
	args: {
		value: "Please summarize the customer feedback.\nHighlight anything we should act on today.",
	},
	play: async ({ canvas }) => {
		const input = canvas.getByRole("textbox", { name: "Message Growth Desk" });
		await expect(input.scrollHeight).toBe(input.clientHeight);
	},
});

/** LongDraft stops growing at the composer's maximum height and scrolls beyond it. */
export const LongDraft = meta.story({
	args: {
		value: [
			"Please summarize the customer feedback from the last sprint.",
			"Highlight anything we should act on today.",
			"Group the rest by theme so we can plan next week.",
			"Then post the summary back in this chat.",
			"Mention anyone who already has a fix in flight.",
			"Finish with the three things you would do first.",
			"Keep it short enough to read on a phone.",
			"Link the tickets you used.",
			"And note anything still unclear.",
		].join("\n"),
	},
	play: async ({ canvas }) => {
		const input = canvas.getByRole("textbox", { name: "Message Growth Desk" });
		await expect(input.scrollHeight).toBeGreaterThan(input.clientHeight);
	},
});

/**
 * SelectMention offers everyone on `@`, narrows the list by name as it is
 * typed, spaces included, moves with the arrow keys, and writes the chosen
 * handle on Enter without sending the draft.
 */
export const SelectMention = meta.story({
	tags: ["ai-generated"],
	play: async ({ canvas, userEvent, args }) => {
		const input = canvas.getByRole("textbox", { name: "Message Growth Desk" });
		await userEvent.type(input, "Ask @");
		await waitFor(() =>
			expect(canvas.getByRole("listbox", { name: "Who to mention" })).toBeVisible(),
		);
		// The three members and bots, then @here and @channel.
		await expect(canvas.getAllByRole("option")).toHaveLength(5);
		await userEvent.type(input, "ri");
		await expect(canvas.getAllByRole("option")).toHaveLength(2);
		await userEvent.keyboard("{ArrowDown}");
		await expect(input).toHaveAttribute(
			"aria-activedescendant",
			canvas.getByRole("option", { name: /Sam Rivera/, selected: true }).id,
		);
		await userEvent.keyboard("{Enter}");
		await expect(args.onValueChange).toHaveBeenLastCalledWith("Ask @sam-rivera ");
		// The chosen member shows in the draft as a chip of their name.
		await waitFor(() => expect(within(input).getByText("@sam-rivera")).toBeVisible());
		await expect(canvas.queryByRole("listbox")).not.toBeInTheDocument();
		await expect(args.onSubmit).not.toHaveBeenCalled();
		// A name is matched as it is written, spaces and all.
		await userEvent.clear(input);
		await userEvent.type(input, "@Sam Ri");
		await expect(canvas.getAllByRole("option")).toHaveLength(1);
	},
});

/**
 * `@here` and `@channel` are offered after the members and bots, written as
 * typed, like a handle, and shown in the draft as a chip.
 */
export const SelectGroupMention = meta.story({
	tags: ["ai-generated"],
	play: async ({ canvas, userEvent, args }) => {
		const input = canvas.getByRole("textbox", { name: "Message Growth Desk" });
		await userEvent.type(input, "Heads up @cha");
		await expect(canvas.getAllByRole("option")).toHaveLength(1);
		// Sam is everyone else in the project.
		await waitFor(() =>
			expect(canvas.getByRole("option", { name: /Notifies 1 member/ })).toBeVisible(),
		);
		await userEvent.keyboard("{Enter}");
		await expect(args.onValueChange).toHaveBeenLastCalledWith("Heads up @channel ");
		await expect(within(input).getByRole("button", { name: "@channel" })).toBeVisible();
		await expect(args.onSubmit).not.toHaveBeenCalled();
	},
});

/** Typing `@` and taking it back leaves the draft empty, not a new line. */
export const TakeBackMention = meta.story({
	play: async ({ args, canvas, userEvent }) => {
		const input = canvas.getByRole("textbox", { name: "Message Growth Desk" });
		await userEvent.type(input, "@{Backspace}");
		await expect(args.onValueChange).toHaveBeenLastCalledWith("");
	},
});

/**
 * Escape closes the list and leaves what was typed. An `@` inside an email
 * address, or an `@` and then a space, never opens it.
 */
export const DismissMention = meta.story({
	tags: ["ai-generated"],
	play: async ({ canvas, userEvent }) => {
		const input = canvas.getByRole("textbox", { name: "Message Growth Desk" });
		await userEvent.type(input, "@sam");
		await waitFor(() => expect(canvas.getByRole("listbox")).toBeVisible());
		await userEvent.keyboard("{Escape}");
		await expect(canvas.queryByRole("listbox")).not.toBeInTheDocument();
		await expect(input.textContent).toBe("@sam");
		await userEvent.clear(input);
		await userEvent.type(input, "sam@");
		await expect(canvas.queryByRole("listbox")).not.toBeInTheDocument();
		await userEvent.clear(input);
		await userEvent.type(input, "meet @ ");
		await expect(canvas.queryByRole("listbox")).not.toBeInTheDocument();
	},
});

/**
 * With the list open, Shift+Enter still breaks the line. A handle typed out in
 * full becomes a chip once a space follows it, and one Backspace removes it.
 */
export const EditMention = meta.story({
	tags: ["ai-generated"],
	play: async ({ args, canvas, userEvent }) => {
		const input = canvas.getByRole("textbox", { name: "Message Growth Desk" });
		await userEvent.type(input, "@sam");
		await waitFor(() => expect(canvas.getByRole("listbox")).toBeVisible());
		await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
		await expect(args.onValueChange).toHaveBeenLastCalledWith("@sam\n");

		await userEvent.clear(input);
		await userEvent.type(input, "@sam-rivera hello");
		await waitFor(() => expect(within(input).getByText("@sam-rivera")).toBeVisible());
		await expect(args.onValueChange).toHaveBeenLastCalledWith("@sam-rivera hello");
		await userEvent.keyboard("{Backspace>7/}");
		await expect(within(input).queryByText("@sam-rivera")).not.toBeInTheDocument();
		await expect(args.onValueChange).toHaveBeenLastCalledWith("");
	},
});

/**
 * Typing `:` and part of a shortcode offers the emoji it names, best match
 * first, and Enter writes the highlighted one without sending. A `:` in a time
 * or a smiley like `:)` offers nothing.
 */
export const EmojiShortcode = meta.story({
	play: async ({ args, canvas, userEvent }) => {
		const input = canvas.getByRole("textbox", { name: "Message Growth Desk" });
		await userEvent.type(input, "Hmm :thin");
		const list = await canvas.findByRole("listbox", { name: "Emoji matching what was typed" });
		await expect(within(list).getAllByRole("option")[0]).toHaveAccessibleName("🤔 :thinking:");
		await userEvent.keyboard("{Enter}");
		await expect(args.onValueChange).toHaveBeenLastCalledWith("Hmm 🤔 ");
		await expect(canvas.queryByRole("listbox")).not.toBeInTheDocument();
		await expect(args.onSubmit).not.toHaveBeenCalled();
		await userEvent.clear(input);
		await userEvent.type(input, "at 10:30 :)");
		await expect(canvas.queryByRole("listbox")).not.toBeInTheDocument();
	},
});

/** A shortcode typed out and closed with its colon becomes its emoji. */
export const ClosedShortcode = meta.story({
	play: async ({ args, canvas, userEvent }) => {
		const input = canvas.getByRole("textbox", { name: "Message Growth Desk" });
		await userEvent.type(input, "Shipped :tad");
		await canvas.findByRole("listbox", { name: "Emoji matching what was typed" });
		await userEvent.type(input, "a:");
		await expect(args.onValueChange).toHaveBeenLastCalledWith("Shipped 🎉");
	},
});

/** SendWithEnter submits the draft while Shift+Enter preserves a line break. */
export const SendWithEnter = meta.story({
	args: { value: "First line\nSecond line" },
	play: async ({ canvas, userEvent, args }) => {
		const input = canvas.getByRole("textbox", { name: "Message Growth Desk" });
		await userEvent.clear(input);
		await userEvent.type(input, "First line");
		await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
		await userEvent.type(input, "Second line");
		await expect(args.onValueChange).toHaveBeenLastCalledWith("First line\nSecond line");
		await expect(args.onSubmit).not.toHaveBeenCalled();
		await userEvent.keyboard("{Enter}");
		await expect(args.onSubmit).toHaveBeenCalledOnce();
	},
});

/** Sending holds the draft while the message is on its way. */
export const Sending = meta.story({
	args: {
		value: "Please summarize the feedback.",
		sending: true,
		submitLabel: "Sending message",
	},
	play: async ({ canvas }) => {
		await expect(canvas.getByRole("button", { name: "Sending message" })).toBeDisabled();
	},
});

/** While a bot replies, the stop button stands in Send's place until there is something to send. */
export const WhileABotReplies = meta.story({
	args: {
		interrupt: {
			replies: [{ id: "first", label: "Growth Desk" }],
			pending: false,
			onInterrupt: fn(),
		},
	},
	play: async ({ args, canvas, userEvent }) => {
		await userEvent.click(canvas.getByRole("button", { name: "Interrupt reply" }));
		await expect(args.interrupt?.onInterrupt).toHaveBeenCalledWith("first");
		await userEvent.type(canvas.getByRole("textbox"), "Check the tests too");
		await expect(canvas.queryByRole("button", { name: "Interrupt reply" })).toBeNull();
		await waitFor(() => expect(canvas.getByRole("button", { name: "Send message" })).toBeVisible());
	},
});

/** With more than one bot answering, choose which reply to stop. */
export const SeveralReplies = meta.story({
	args: {
		interrupt: {
			replies: [
				{ id: "first", label: "Growth Desk and Issue Triager for Sam Rivera" },
				{ id: "second", label: "Issue Triager for Robin Vale" },
			],
			pending: false,
			onInterrupt: fn(),
		},
	},
	play: async ({ args, canvas, canvasElement, userEvent }) => {
		await userEvent.click(canvas.getByRole("button", { name: "Interrupt a reply" }));
		const menu = within(canvasElement.ownerDocument.body);
		await userEvent.click(
			await menu.findByRole("menuitem", { name: "Interrupt Issue Triager for Robin Vale" }),
		);
		await expect(args.interrupt?.onInterrupt).toHaveBeenCalledExactlyOnceWith("second");
	},
});

/** Once asked to stop, the stop button waits, disabled, for the reply to end. */
export const Interrupting = meta.story({
	args: {
		interrupt: {
			replies: [{ id: "first", label: "Growth Desk" }],
			pending: true,
			onInterrupt: fn(),
		},
	},
	play: async ({ canvas }) => {
		await expect(canvas.getByRole("button", { name: "Interrupt reply" })).toBeDisabled();
	},
});

/** SendFailed preserves the draft and exposes the error beside the retry action. */
export const SendFailed = meta.story({
	args: { value: "Please summarize the feedback.", error: "Could not send. Try again." },
});

/**
 * Text run up against a chip, as when the space after it is deleted, is still
 * sent with the mention apart from it, so the mention still names the bot.
 */
export const TextAgainstAChip = meta.story({
	play: async ({ args, canvas, userEvent }) => {
		const input = canvas.getByRole("textbox", { name: "Message Growth Desk" });
		await userEvent.type(input, "@issue-triager we can start");
		await waitFor(() => expect(within(input).getByText("Issue Triager")).toBeVisible());
		// To just after the space that follows the chip, which goes.
		await userEvent.keyboard("{ArrowLeft>12/}{Backspace}");
		await expect(input.textContent).toBe("@Issue Triagerwe can start");
		await expect(args.onValueChange).toHaveBeenLastCalledWith("@issue-triager we can start");
	},
});

/** A mentioned bot shows in the draft as a chip of its face and name, where it was mentioned. */
export const MentionChip = meta.story({
	args: { value: "@issue-triager can you check the quote?" },
	play: async ({ canvas }) => {
		const input = canvas.getByRole("textbox", { name: "Message Growth Desk" });
		await waitFor(() => expect(within(input).getByText("Issue Triager")).toBeVisible());
		await expect(input.textContent).toBe("@Issue Triager can you check the quote?");
	},
});

/**
 * A mention in the draft opens the same card as one sent: on a click, or on
 * Enter or Space once Tab reaches its chip, which neither sends the draft nor
 * changes it. Escape closes the card and leaves the caret after the chip.
 * Typing on a chip with the focus goes on in the text after it, and Backspace
 * removes the chip.
 */
export const MentionCardsInTheDraft = meta.story({
	args: { value: "@issue-triager and @here can you check the quote?" },
	decorators: [
		function WithBots(Story) {
			const [queryClient] = useState(() => {
				const client = new QueryClient();
				client.setQueryData(["workspaces"], [workspace]);
				client.setQueryData(
					["bots", workspace.id],
					[
						{
							...growthDesk,
							...issueTriager,
							description: "Sorts new issues by area and urgency.",
						},
					],
				);
				return client;
			});
			useEffect(() => () => queryClient.clear(), [queryClient]);
			return (
				<QueryClientProvider client={queryClient}>
					<Story />
				</QueryClientProvider>
			);
		},
	],
	play: async ({ args, canvas, userEvent }) => {
		const page = within(document.body);
		const input = canvas.getByRole("textbox", { name: "Message Growth Desk" });
		await userEvent.click(within(input).getByRole("button", { name: /Issue Triager/ }));
		const botCard = await page.findByRole("dialog", { name: /Issue Triager/ });
		await waitFor(async () =>
			expect(
				await within(botCard).findByText("Sorts new issues by area and urgency."),
			).toBeVisible(),
		);
		await userEvent.keyboard("{Escape}");
		await waitFor(() => expect(page.queryByRole("dialog")).toBeNull());

		await expect(input).toHaveFocus();

		within(input).getByRole("button", { name: "@here" }).focus();
		await userEvent.keyboard("{Enter}");
		const hereCard = await page.findByRole("dialog", { name: "@here" });
		await waitFor(() => expect(within(hereCard).getByText("Sam Rivera")).toBeVisible());
		await userEvent.keyboard("{Escape}");
		await waitFor(() => expect(page.queryByRole("dialog")).toBeNull());
		await expect(args.onSubmit).not.toHaveBeenCalled();
		await expect(args.onValueChange).not.toHaveBeenCalled();
		// Escape leaves the caret after the chip, to go on typing there.
		await expect(input).toHaveFocus();
		await userEvent.keyboard(",");
		await expect(args.onValueChange).toHaveBeenLastCalledWith(
			"@issue-triager and @here, can you check the quote?",
		);

		// Typing on a chip with the focus goes on in the text after it, and Backspace removes it.
		within(input)
			.getByRole("button", { name: /Issue Triager/ })
			.focus();
		await userEvent.keyboard("!");
		await expect(input).toHaveFocus();
		await expect(args.onValueChange).toHaveBeenLastCalledWith(
			"@issue-triager! and @here, can you check the quote?",
		);
		within(input).getByRole("button", { name: "@here" }).focus();
		await userEvent.keyboard("{Backspace}");
		await expect(args.onValueChange).toHaveBeenLastCalledWith(
			"@issue-triager! and , can you check the quote?",
		);
	},
});

/**
 * LineKeysPastAChip: ⇧⌘← selects to the start of the line and ⌘⌫ deletes to
 * it, going past a chip, where the browser on its own stops at the chip.
 */
export const LineKeysPastAChip = meta.story({
	args: { value: "@issue-triager can you check the quote?" },
	play: async ({ args, canvas, userEvent }) => {
		const input = canvas.getByRole("textbox", { name: "Message Growth Desk" });
		await userEvent.click(input);
		await userEvent.keyboard("{End}{Shift>}{Meta>}{ArrowLeft}{/Meta}{/Shift}");
		// The range, not the selection, reads out a chip, whose text can't be selected on its own.
		await expect(document.getSelection()?.getRangeAt(0).toString()).toBe(
			"@Issue Triager can you check the quote?",
		);
		await userEvent.keyboard("{End}{Meta>}{Backspace}{/Meta}");
		await expect(args.onValueChange).toHaveBeenLastCalledWith("");
	},
});

/**
 * ReplyingTo is a draft answering a message: the strip over it names whom and
 * what, and its × or Escape stops replying, leaving the draft as it is.
 */
export const ReplyingTo = meta.story({
	args: {
		value: "Add the pricing page fix too",
		replyingTo: {
			message: {
				id: "0199a3a0-0000-7000-8000-000000000c11",
				author: mentionable[0] as Extract<Participant, { kind: "bot" }>,
				preview:
					"The release notes are drafted. Checkout gets the retry fix, and search gets the new filters.",
			},
			onCancel: fn(),
		},
	},
	play: async ({ args, canvas, userEvent }) => {
		await waitFor(() => expect(canvas.getByText("Issue Triager")).toBeVisible());
		await userEvent.click(canvas.getByRole("button", { name: /^Stop replying to / }));
		await expect(args.replyingTo?.onCancel).toHaveBeenCalledTimes(1);
		await userEvent.click(canvas.getByRole("textbox", { name: "Message Growth Desk" }));
		await userEvent.keyboard("{Escape}");
		await expect(args.replyingTo?.onCancel).toHaveBeenCalledTimes(2);
		await expect(args.onValueChange).not.toHaveBeenCalled();
	},
});

/** Even when the name is cut short, the right edge of the reply button stays tappable. */
export const LongReplyNameOnPhone = meta.story({
	globals: { viewport: { value: "iphone5", isRotated: false } },
	args: {
		replyingTo: {
			message: {
				id: "0199a3a0-0000-7000-8000-000000000c12",
				author: { ...issueTriager, kind: "bot", name: "Customer Success Team Assistant" },
				preview: "The release notes are ready.",
			},
			onCancel: fn(),
		},
	},
	play: async ({ canvas }) => {
		const stop = canvas.getByRole("button", {
			name: "Stop replying to Customer Success Team Assistant",
		});
		const { right, top, height } = stop.getBoundingClientRect();
		await expect(stop.contains(document.elementFromPoint(right - 1, top + height / 2))).toBe(true);
		await expect(stop.scrollWidth).toBeLessThanOrEqual(stop.clientWidth);
	},
});

/** Files chosen in the system's picker are attached in the order chosen. */
export const ChooseFiles = meta.story({
	play: async ({ args, canvasElement, userEvent }) => {
		const picker = canvasElement.querySelector<HTMLInputElement>('input[type="file"]');
		if (!picker) throw new Error("The composer has no file picker");
		const files = [
			new File(["%PDF"], "acme-retail-request.pdf", { type: "application/pdf" }),
			new File(["a,b"], "q4-pipeline.csv", { type: "text/csv" }),
		];
		await userEvent.upload(picker, files);
		await expect(args.attachments.attach).toHaveBeenCalledWith(files);
	},
});

/** A long paste keeps the caret in view, even when more of the draft follows it. */
export const PasteLongMessage = meta.story({
	globals: { viewport: { value: "iphone12", isRotated: false } },
	play: async ({ canvas, userEvent }) => {
		const input = canvas.getByRole("textbox", { name: "Message Growth Desk" });
		const agenda = Array.from({ length: 12 }, (_, i) => `Review the week ${i + 1} report`).join(
			"\n",
		);
		await userEvent.click(input);
		await userEvent.paste(`${agenda}\n`);
		await expect(input.scrollHeight).toBeGreaterThan(input.clientHeight);
		await waitFor(() => expect(input.scrollTop + input.clientHeight).toBe(input.scrollHeight));

		document.getSelection()?.collapse(input, 0);
		input.scrollTop = 0;
		await userEvent.paste(`Last quarter\n${agenda}\n\nThis quarter\n`);
		await waitFor(() => {
			const caret = document.getSelection()?.getRangeAt(0).getBoundingClientRect();
			const box = input.getBoundingClientRect();
			expect(caret?.top).toBeGreaterThanOrEqual(box.top);
			expect(caret?.bottom).toBeLessThanOrEqual(box.bottom);
		});
	},
});

/** Pasting a file, such as a screenshot, attaches it rather than writing anything into the draft. */
export const PasteFiles = meta.story({
	play: async ({ args, canvas, userEvent }) => {
		const input = canvas.getByRole("textbox", { name: "Message Growth Desk" });
		const screenshot = new File(["png"], "image.png", { type: "image/png" });
		const clipboard = new DataTransfer();
		clipboard.items.add(screenshot);
		await userEvent.click(input);
		await userEvent.paste(clipboard);
		await expect(args.attachments.attach).toHaveBeenCalledWith([screenshot]);
		await expect(input.textContent).toBe("");
	},
});

/**
 * Cells copied from a spreadsheet, or text from a document, come with a
 * picture of them beside the text: the text is what is pasted.
 */
export const PasteFromOffice = meta.story({
	play: async ({ args, canvas, userEvent }) => {
		const input = canvas.getByRole("textbox", { name: "Message Growth Desk" });
		const clipboard = new DataTransfer();
		clipboard.setData("text/plain", "Q3 revenue\t1.2M");
		clipboard.items.add(new File(["png"], "image.png", { type: "image/png" }));
		await userEvent.click(input);
		await userEvent.paste(clipboard);
		await expect(args.onValueChange).toHaveBeenLastCalledWith("Q3 revenue\t1.2M");
		await expect(args.attachments.attach).not.toHaveBeenCalled();
	},
});

/**
 * Attaching: an image uploading, a PDF done and a video too large to send.
 * Send stays off, and says why, until the upload finishes and the failed file
 * is removed.
 */
export const Attaching = meta.story({
	args: { attachments: withFiles([pricingPageUploading, acmeRequest, callRecordingTooLarge]) },
	play: async ({ args, canvas, userEvent }) => {
		await expect(canvas.getByRole("button", { name: "Send message" })).toBeDisabled();
		await expect(canvas.getByText("Remove the file that failed")).toBeInTheDocument();
		await expect(
			canvas.getByRole("progressbar", { name: "Uploading pricing-page-new.svg" }),
		).toHaveAttribute("aria-valuenow", "64");
		// Too large to upload, so there is nothing to retry.
		await expect(
			canvas.queryByRole("button", { name: "Retry sales-call-recording.mp4" }),
		).not.toBeInTheDocument();
		const draft = canvas.getByRole("textbox", { name: "Message Growth Desk" });
		await userEvent.click(draft);
		await userEvent.click(canvas.getByRole("button", { name: "Remove sales-call-recording.mp4" }));
		await expect(args.attachments.remove).toHaveBeenCalledWith(callRecordingTooLarge.key);
		await expect(draft).toHaveFocus();
	},
});

/** Files still uploading hold Send back, and the hint counts them. */
export const Uploading = meta.story({
	args: {
		value: "Here's the pricing page and Acme's request.",
		attachments: withFiles([
			pricingPageUploading,
			{ ...acmeRequest, upload: { state: "uploading", progress: 0.3 } },
		]),
	},
	play: async ({ canvas }) => {
		await expect(canvas.getByRole("button", { name: "Send message" })).toBeDisabled();
		await expect(canvas.getByText("2 files uploading")).toBeInTheDocument();
	},
});

/**
 * A failed upload blocks Send until it is retried or removed. Why it failed
 * is written beneath the files, and describes its buttons. Retry uploads it
 * again on the same chip.
 */
export const FailedBlocksSend = meta.story({
	args: {
		value: "Here's Acme's request, the new pricing page and the board pack.",
		attachments: withFiles([pricingPageReady, acmeRequest, boardPackFailed]),
	},
	play: async ({ args, canvas, userEvent }) => {
		await expect(canvas.getByRole("button", { name: "Send message" })).toBeDisabled();
		await expect(canvas.getByText("Remove or retry the file that failed")).toBeInTheDocument();
		await waitFor(() => expect(canvas.getByText(/The upload didn't finish/)).toBeVisible());
		const retry = canvas.getByRole("button", { name: "Retry q3-board-pack-v2.pdf" });
		await expect(retry).toHaveAccessibleDescription(
			"q3-board-pack-v2.pdf: The upload didn't finish. Check your connection and retry.",
		);
		await expect(
			canvas.getByRole("button", { name: "Remove q3-board-pack-v2.pdf" }),
		).toHaveAccessibleDescription(/The upload didn't finish/);
		const draft = canvas.getByRole("textbox", { name: "Message Growth Desk" });
		await userEvent.click(draft);
		await userEvent.click(retry);
		await expect(args.attachments.retry).toHaveBeenCalledWith(boardPackFailed.key);
		await expect(draft).toHaveFocus();
	},
});

/** A file the API refused for what it is offers no Retry, since it would only be refused again. */
export const RefusedFile = meta.story({
	args: { attachments: withFiles([acmeRequest, installerRefused]) },
	play: async ({ canvas }) => {
		await waitFor(() =>
			expect(canvas.getByText(/This kind of file can't be attached/)).toBeVisible(),
		);
		await expect(canvas.getByText("Remove the file that failed")).toBeInTheDocument();
		await expect(
			canvas.queryByRole("button", { name: "Retry setup-helper.exe" }),
		).not.toBeInTheDocument();
		await expect(
			canvas.getByRole("button", { name: "Remove setup-helper.exe" }),
		).toHaveAccessibleDescription(/This kind of file can't be attached/);
	},
});

/**
 * Removing a file from the keyboard keeps the focus among the files: on the
 * next one's remove button, or the one before when it was the last.
 */
export const RemoveFromKeyboard = meta.story({
	args: { attachments: withFiles([pricingPageReady, acmeRequest]) },
	render: function Removable(args) {
		const [items, setItems] = useState(args.attachments.items);
		return (
			<ChatComposer
				{...args}
				attachments={{
					...args.attachments,
					items,
					remove: (key) => {
						setItems((current) => current.filter((item) => item.key !== key));
						args.attachments.remove(key);
					},
				}}
			/>
		);
	},
	play: async ({ canvas, userEvent }) => {
		await userEvent.tab();
		await expect(canvas.getByRole("button", { name: "Remove pricing-page-new.svg" })).toHaveFocus();
		await userEvent.keyboard("{Enter}");
		await expect(
			canvas.getByRole("button", { name: "Remove acme-retail-request.pdf" }),
		).toHaveFocus();
		await userEvent.keyboard("{Enter}");
		await expect(canvas.getByRole("textbox", { name: "Message Growth Desk" })).toHaveFocus();
		await expect(canvas.queryByRole("list", { name: "Attached files" })).not.toBeInTheDocument();
	},
});

/** With two failed, the hint counts them. */
export const TwoFailed = meta.story({
	args: { attachments: withFiles([boardPackFailed, callRecordingTooLarge]) },
	play: async ({ canvas }) => {
		await expect(canvas.getByText("Remove or retry the 2 files that failed")).toBeInTheDocument();
	},
});

/** Text and two files, all uploaded, so Send turns on. */
export const ReadyToSend = meta.story({
	args: {
		value: "Here's Acme's request and the new pricing page. Can you check the numbers?",
		attachments: withFiles([pricingPageReady, acmeRequest]),
	},
	play: async ({ args, canvas, userEvent }) => {
		await userEvent.click(canvas.getByRole("button", { name: "Send message" }));
		await expect(args.onSubmit).toHaveBeenCalledOnce();
	},
});

/** A message can be files only: with nothing typed, uploaded files still turn Send on. */
export const FilesOnly = meta.story({
	args: { attachments: withFiles([pricingPageReady, acmeRequest]) },
	play: async ({ canvas }) => {
		await expect(canvas.getByRole("button", { name: "Send message" })).toBeEnabled();
	},
});

/**
 * FileLimit: 23 files dropped and the first 20 attached. The note says what
 * was left out, the tray scrolls, and the + menu's upload turns off.
 */
export const FileLimit = meta.story({
	args: { attachments: withFiles(invoicesAtLimit, 3) },
	play: async ({ canvas, userEvent }) => {
		await expect(
			canvas.getByText("3 files weren't added. A message can have 20 at most."),
		).toBeVisible();
		await userEvent.click(canvas.getByRole("button", { name: "Add" }));
		await expect(
			await within(document.body).findByRole("menuitem", { name: "20 files is the most" }),
		).toHaveAttribute("aria-disabled", "true");
		await userEvent.keyboard("{Escape}");
		await expect(canvas.getByText("20 of 20 files")).toBeInTheDocument();
		await expect(canvas.getByRole("button", { name: "Send message" })).toBeEnabled();
	},
});

/** On a phone, the tray stays in one row that scrolls sideways. */
export const AttachingOnPhone = meta.story({
	globals: { viewport: { value: "iphone12", isRotated: false } },
	args: { attachments: withFiles([pricingPageUploading, acmeRequest, callRecordingTooLarge]) },
	play: async ({ canvas }) => {
		await expect(
			canvas.getByRole("button", { name: "Remove acme-retail-request.pdf" }),
		).toBeInTheDocument();
	},
});

/** A full tray keeps each focused remove button in view and leaves the draft editable. */
export const FileLimitOnPhone = meta.story({
	globals: { viewport: { value: "iphone12", isRotated: false } },
	args: { attachments: withFiles(invoicesAtLimit, 3) },
	play: async ({ canvas, canvasElement, userEvent }) => {
		const tray = canvas.getByRole("list", { name: "Attached files" });
		await expect(tray.clientWidth).toBeLessThanOrEqual(canvasElement.clientWidth);
		for (const remove of within(tray).getAllByRole("button", { name: /^Remove / })) {
			await userEvent.tab();
			await expect(remove).toHaveFocus();
			const bounds = tray.getBoundingClientRect();
			const button = remove.getBoundingClientRect();
			await expect(button.left).toBeGreaterThanOrEqual(bounds.left);
			await expect(button.right).toBeLessThanOrEqual(bounds.right);
		}

		const draft = canvas.getByRole("textbox", { name: "Message Growth Desk" });
		await userEvent.click(draft);
		await userEvent.keyboard("Check these invoices.");
		await expect(draft).toHaveFocus();
		await expect(draft).toHaveTextContent("Check these invoices.");
		await expect(draft.getBoundingClientRect().top).toBeGreaterThanOrEqual(
			tray.getBoundingClientRect().bottom,
		);
	},
});
