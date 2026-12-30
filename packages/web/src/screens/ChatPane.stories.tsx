import type { Bot, MemberParticipant, Message } from "@sugabots/contracts";
import { testMember } from "@sugabots/contracts/testing";
import { HttpResponse, http } from "msw";
import { expect, waitFor, within } from "storybook/test";
import preview from "#storybook/preview";
import { readStored, writeStored } from "@/lib/browser-storage.ts";
import { draftKey } from "@/lib/chat-draft.ts";
import {
	accountManager,
	growthDesk,
	leadResearcher,
	revenue,
} from "@/shell/story-fixtures.test-support.ts";
import {
	appHandlers,
	chatPath,
	StoryApp,
	storyChatFor,
	storyMember,
	storyMessage,
	storyProjectChatFor,
	storyWorkspace,
} from "@/story-app.test-support.tsx";

/*
 * A chat as it opens: its header, its messages and the composer at its foot,
 * in a bot's own chats or a project's.
 */

const chatId = storyChatFor(growthDesk).id;
const messagesInChat = [
	storyMessage({
		id: "a1",
		chatId,
		by: growthDesk,
		text: "Six of last night's leads replied. Two asked for pricing.",
		at: "2026-09-18T06:04:00.000Z",
	}),
	storyMessage({
		id: "a2",
		chatId,
		by: "you",
		text: "Draft replies to both, and keep them short.",
		at: "2026-09-18T06:06:00.000Z",
	}),
	storyMessage({
		id: "a3",
		chatId,
		by: growthDesk,
		text: "Drafted both. They're ready for a last look.",
		at: "2026-09-18T06:07:00.000Z",
	}),
];

const projectChatId = storyProjectChatFor(revenue).id;
const samRivera = testMember({ id: "0199a3a0-0000-7000-8000-000000000002", name: "Sam Rivera" });
const jayYoung = testMember({ id: "0199a3a0-0000-7000-8000-000000000012", name: "Jay Young" });

/** The `index`th message in the Revenue project's chat, a minute after the one before it. */
function projectChatMessage(index: number, by: Bot | "you", text: string): Message {
	return storyMessage({
		id: `b${index.toString(16)}`,
		chatId: projectChatId,
		by,
		text,
		at: `2026-09-18T09:${String(10 + index).padStart(2, "0")}:00.000Z`,
	});
}

/** As `projectChatMessage`, written by another of the project's members. */
function memberMessage(index: number, member: MemberParticipant, text: string): Message {
	return { ...projectChatMessage(index, "you", text), author: member };
}

const membersAndBotsTalking = [
	memberMessage(
		0,
		samRivera,
		"Fernhill replied about the annual tier. They want 20% off if they sign this month.",
	),
	projectChatMessage(
		1,
		growthDesk,
		"They're at 40 seats and growing about 10% a month, so 10% off still keeps the deal above target.",
	),
	projectChatMessage(2, "you", "Let's offer 10% and a quarterly check-in on seat growth."),
	projectChatMessage(
		3,
		accountManager,
		"I've drafted the reply with the 10% offer and the check-in. It's ready for a look.",
	),
	memberMessage(4, jayYoung, "Brightwater asked for a discount on the same tier."),
	projectChatMessage(
		5,
		growthDesk,
		"Brightwater has 12 seats and hasn't grown since spring. I'd hold the list price and offer onboarding help instead.",
	),
	memberMessage(6, samRivera, "Agreed. Can you draft that one too?"),
	projectChatMessage(7, growthDesk, "Done. Both drafts are in the pricing folder."),
	projectChatMessage(8, "you", "Send Fernhill's today and hold Brightwater's until Monday."),
	projectChatMessage(
		9,
		accountManager,
		"Fernhill's reply is sent, and Brightwater's goes out Monday at 9am.",
	),
	memberMessage(10, jayYoung, "Thanks. I'll update the pipeline once they answer."),
];

const meta = preview.meta({
	title: "Product/Chat Pane",
	parameters: { layout: "fullscreen" },
});

/** BotChat is a chat with one bot, its messages in order above the composer. */
export const BotChat = meta.story({
	beforeEach({ msw }) {
		msw.use(...appHandlers({ messages: { [growthDesk.id]: messagesInChat } }));
	},
	render: () => <StoryApp path={chatPath(growthDesk)} />,
	play: async ({ canvas }) => {
		const log = await canvas.findByRole("log", { name: "Chat messages" });
		await expect(
			await within(log).findByText("Drafted both. They're ready for a last look."),
		).toBeInTheDocument();
		await expect(canvas.getByRole("textbox", { name: /^Message / })).toBeVisible();
	},
});

/** The member keeps the original bot's work even when a new bot uses its name. */
const deletedBot: Bot = {
	...leadResearcher,
	name: growthDesk.name,
	handle: growthDesk.handle,
	deleted: true,
	permissions: {
		update: false,
		delete: false,
		talk: false,
		resources: {
			readHistory: true,
			openSettings: true,
			deleteFiles: false,
			resolveChats: false,
			editFiles: false,
			manageConnectors: false,
			manageAutomations: false,
			pauseAutomations: false,
			runAutomations: false,
			useDesktop: false,
			manageComputer: false,
		},
	},
};

export const DeletedBot = meta.story({
	beforeEach({ msw }) {
		msw.use(
			...appHandlers({
				bots: [growthDesk, deletedBot],
				messages: {
					[deletedBot.id]: [
						storyMessage({
							id: "a4",
							chatId: storyChatFor(deletedBot).id,
							by: deletedBot,
							text: "I saved the draft in Files.",
							at: "2026-09-18T06:07:00.000Z",
						}),
					],
				},
			}),
		);
	},
	render: () => <StoryApp path={chatPath(deletedBot)} />,
	play: async ({ canvas }) => {
		await expect(await canvas.findByText("I saved the draft in Files.")).toBeInTheDocument();
		await expect(canvas.queryByRole("textbox", { name: /^Message / })).toBeNull();
		await expect(canvas.getByText(/Your chats, files and settings are still here/)).toBeVisible();
	},
});
/** Returning to a chat reuses its completed upload. Discarding the draft clears the file and text. */
export const DiscardRestoredDraft = meta.story({
	beforeEach({ msw }) {
		const api = import.meta.env.VITE_API_URL;
		let uploaded = false;
		msw.use(
			...appHandlers(),
			http.post(`${api}/projects/:projectId/uploads`, () => {
				if (uploaded) return new HttpResponse(null, { status: 409 });
				uploaded = true;
				return HttpResponse.json(
					{
						id: "0199a3a0-0000-7000-8000-0000000000b1",
						name: "notes.txt",
						contentType: "text/plain",
						size: 5,
					},
					{ status: 201 },
				);
			}),
			http.delete(
				`${api}/projects/:projectId/uploads/:fileId`,
				() => new HttpResponse(null, { status: 204 }),
			),
		);
	},
	play: async ({ mount, userEvent, canvasElement }) => {
		const path = chatPath(growthDesk);
		const first = await mount(<StoryApp path={path} key="first" />);
		const draft = await first.findByRole("textbox", { name: /^Message / });
		await userEvent.click(draft);
		await userEvent.paste("Read this");
		const picker = canvasElement.querySelector<HTMLInputElement>('input[type="file"]');
		if (!picker) throw new Error("The composer has no file picker");
		await userEvent.upload(picker, new File(["Notes"], "notes.txt", { type: "text/plain" }));
		await first.findByRole("button", { name: "Remove notes.txt" });
		await waitFor(() => expect(first.getByRole("button", { name: "Send message" })).toBeEnabled());

		const restored = await mount(<StoryApp path={path} key="restored" />);
		await expect(await restored.findByRole("textbox", { name: /^Message / })).toHaveTextContent(
			"Read this",
		);
		await restored.findByRole("button", { name: "Remove notes.txt" });
		await waitFor(() =>
			expect(restored.getByRole("button", { name: "Send message" })).toBeEnabled(),
		);
		await userEvent.click(restored.getByRole("button", { name: "Add" }));
		await userEvent.click(
			await within(document.body).findByRole("menuitem", { name: "Discard draft" }),
		);

		const next = await mount(<StoryApp path={path} key="next" />);
		await expect(await next.findByRole("textbox", { name: /^Message / })).toHaveTextContent(/^$/);
		await expect(next.queryByRole("button", { name: "Remove notes.txt" })).toBeNull();
	},
});

/** EmptyBotChat is a chat nobody has written in yet: the composer waits for the first message. */
export const EmptyBotChat = meta.story({
	beforeEach({ msw }) {
		msw.use(...appHandlers());
	},
	render: () => <StoryApp path={chatPath(growthDesk)} />,
	play: async ({ canvas }) => {
		await expect(await canvas.findByRole("textbox", { name: /^Message / })).toBeVisible();
	},
});

/** A deleted author's replies stay in the project while its other bots can still answer. */
export const ProjectChat = meta.story({
	beforeEach({ msw }) {
		msw.use(
			...appHandlers({
				projectChatMessages: {
					[revenue.id]: [projectChatMessage(1, deletedBot, "The report is in Files.")],
				},
			}),
		);
	},
	render: () => (
		<StoryApp
			path={`/${storyWorkspace.slug}/projects/${revenue.slug}/${storyProjectChatFor(revenue).id}`}
		/>
	),
	play: async ({ canvas }) => {
		const title = storyProjectChatFor(revenue).title;
		await expect(await canvas.findByRole("heading", { name: title, level: 1 })).toBeVisible();
		await expect(await canvas.findByText("Growth Desk (Deleted bot)")).toBeInTheDocument();
		await expect(canvas.getByRole("textbox", { name: /^Message / })).toBeVisible();
	},
});

/**
 * LongProjectChat is a project's chat where several members and bots talk. Beside
 * the log, a mark stands for each member's message: pointing at one, or moving
 * along them from the keyboard, shows what was said and the reply.
 */
export const LongProjectChat = meta.story({
	globals: { viewport: { value: "desktop", isRotated: false } },
	beforeEach({ msw }) {
		msw.use(...appHandlers({ projectChatMessages: { [revenue.id]: membersAndBotsTalking } }));
		// The minimap needs room beside the messages when the sidebar is open.
		const key = "sugabots-details-open";
		const previous = readStored(key);
		writeStored(key, "closed");
		return () => {
			writeStored(key, previous);
		};
	},
	render: () => (
		<StoryApp path={`/${storyWorkspace.slug}/projects/${revenue.slug}/${projectChatId}`} />
	),
	play: async ({ canvas, userEvent }) => {
		const strip = await canvas.findByRole("button", { name: "Jump to a message" });
		strip.focus();
		await userEvent.keyboard("{End}");
		await expect(strip).toHaveAccessibleName(
			"Jump to message: Thanks. I'll update the pipeline once they answer.",
		);
		await userEvent.keyboard("{ArrowUp}");
		await expect(strip).toHaveAccessibleName(
			"Jump to message: Send Fernhill's today and hold Brightwater's until Monday.",
		);
		await expect(canvas.getByRole("button", { name: "Next message" })).toBeDisabled();
	},
});

/** A message action reached by keyboard stays above a growing draft as the chat scrolls. */
export const ActionsAboveTheDraft = LongProjectChat.extend({
	tags: ["ai-generated"],
	play: async ({ canvas, userEvent }) => {
		const draft = await canvas.findByRole("textbox", { name: /^Message / });
		await userEvent.click(draft);
		await userEvent.keyboard(
			"Check the annual discount.{Shift>}{Enter}{/Shift}Then draft a reply to Fernhill.",
		);
		const log = await canvas.findByRole("log", { name: "Chat messages" });
		for (const reply of within(log).getAllByRole("button", { name: "Reply" })) {
			reply.focus();
			await expect(reply).toHaveFocus();
			await expect(reply.getBoundingClientRect().bottom).toBeLessThanOrEqual(
				draft.getBoundingClientRect().top,
			);
		}
	},
});

/** OnAPhone is the same chat taking the screen, under a compact header with Back. */
export const OnAPhone = meta.story({
	globals: { viewport: { value: "iphone12", isRotated: false } },
	beforeEach({ msw }) {
		// These stories share a chat that remembers unsent drafts between visits.
		writeStored(draftKey(storyMember.id, chatId), null);
		msw.use(...appHandlers({ messages: { [growthDesk.id]: messagesInChat } }));
	},
	render: () => <StoryApp path={chatPath(growthDesk)} />,
	play: async ({ canvas }) => {
		const log = await canvas.findByRole("log", { name: "Chat messages" });
		await expect(await within(log).findByText(/Two asked for pricing/)).toBeInTheDocument();
		await expect(canvas.getByRole("link", { name: `Back to ${growthDesk.name}` })).toBeVisible();
	},
});

/** Tabbing toward the latest message must not pull the focused action under the header. */
export const ActionsBelowTheHeader = OnAPhone.extend({
	globals: { viewport: { value: "phoneOnItsSide", isRotated: false } },
	play: async ({ canvas, userEvent }) => {
		// A resize can scroll the chat, and scrolling can change whether it follows new messages.
		async function settleScroll() {
			await new Promise(requestAnimationFrame);
			await new Promise(requestAnimationFrame);
		}
		const log = await canvas.findByRole("log", { name: "Chat messages" });
		const [firstReply] = await within(log).findAllByRole("button", { name: "Reply" });
		if (!firstReply) throw new Error("Missing reply action");
		document.documentElement.style.setProperty("--visible-height", "280px");
		await settleScroll();
		firstReply.focus();
		await canvas.findByRole("button", { name: "Go to latest" });
		await userEvent.tab();
		const [, nextCopy] = within(log).getAllByRole("button", { name: "Copy text" });
		if (!nextCopy) throw new Error("Missing copy action on the next message");
		await settleScroll();
		await expect(nextCopy).toHaveFocus();
		const back = canvas.getByRole("link", { name: `Back to ${growthDesk.name}` });
		await expect(nextCopy.getBoundingClientRect().top).toBeGreaterThanOrEqual(
			back.getBoundingClientRect().bottom,
		);
	},
});

/** A suggestion must leave Add reachable even in the space above a landscape keyboard. */
export const AddWhileTypingOnAPhone = OnAPhone.extend({
	globals: { viewport: { value: "phoneOnItsSide", isRotated: false } },
	play: async ({ canvas, userEvent }) => {
		const draft = await canvas.findByRole("textbox", { name: /^Message / });
		await userEvent.type(draft, "@");
		document.documentElement.style.setProperty("--visible-height", "150px");
		const choices = await canvas.findByRole("listbox");
		const add = canvas.getByRole("button", { name: "Add" });
		await waitFor(() => {
			const { bottom } = choices.getBoundingClientRect();
			expect(bottom).toBeLessThanOrEqual(add.getBoundingClientRect().top);
			expect(bottom).toBeLessThanOrEqual(draft.getBoundingClientRect().top);
		});
		const { left, top, width, height } = add.getBoundingClientRect();
		const coords = { clientX: left + width / 2, clientY: top + height / 2 };
		await userEvent.pointer({ keys: "[MouseLeft>]", target: add, coords });
		const released = document.elementFromPoint(coords.clientX, coords.clientY);
		await userEvent.pointer({ keys: "[/MouseLeft]", target: released ?? document.body, coords });
		const body = within(document.body);
		await waitFor(() =>
			expect(body.getByRole("menuitem", { name: "Mention a bot" })).toBeVisible(),
		);
		await expect(draft).toHaveTextContent(/^@$/);
	},
});

/** The keyboard can shorten the list after it opens. Keep the whole selected choice in view. */
export const SuggestionsAboveTheKeyboard = OnAPhone.extend({
	tags: ["ai-generated"],
	play: async ({ canvas, userEvent }) => {
		const draft = await canvas.findByRole("textbox", { name: /^Message / });
		await userEvent.type(draft, ":sm");
		const first = await canvas.findByRole("option", { selected: true });
		await userEvent.keyboard("{ArrowUp}");
		const last = canvas.getByRole("option", { selected: true });
		await expect(last).not.toBe(first);
		document.documentElement.style.setProperty("--visible-height", "260px");

		function expectInView(option: HTMLElement) {
			const { left, width, top, bottom } = option.getBoundingClientRect();
			expect(draft).toHaveAttribute("aria-activedescendant", option.id);
			for (const y of [top + 1, bottom - 1]) {
				expect(option.contains(document.elementFromPoint(left + width / 2, y))).toBe(true);
			}
		}
		await waitFor(() => expectInView(last));
		await userEvent.keyboard("{ArrowDown}");
		await waitFor(() => expectInView(first));
		// Swiping through the choices leaves the highlight on the first one.
		const list = canvas.getByRole("listbox");
		list.scrollTop = list.scrollHeight;
		await userEvent.keyboard("ile");
		await waitFor(() => expectInView(canvas.getByRole("option", { selected: true })));
		await userEvent.keyboard("{Tab}");
		await expect(canvas.queryByRole("listbox")).not.toBeInTheDocument();
		await expect(draft).toHaveTextContent("😄");
		await expect(draft).toHaveFocus();
	},
});
