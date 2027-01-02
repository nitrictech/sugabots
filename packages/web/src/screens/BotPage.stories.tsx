import {
	type ListedWrittenFile,
	type MemberParticipant,
	type Message,
	type Run,
	type StreamEvent,
	streamEvent,
	type ToolApprovalDecision,
	type ToolCallPart,
} from "@sugabots/contracts";
import { listedChat, testMember } from "@sugabots/contracts/testing";
import { delay, HttpResponse, http, type WebSocketHandler } from "msw";
import { expect, screen, userEvent, waitFor, within } from "storybook/test";
import preview from "#storybook/preview";
import {
	growthDesk,
	leadResearcher,
	revenue,
	storyBots,
} from "@/shell/story-fixtures.test-support.ts";
import {
	appHandlers,
	chatPath,
	connectorHandlers,
	holdLiveEditor,
	refuseLiveEditor,
	StoryApp,
	storyChatDetails,
	storyChatFor,
	storyMember,
	storyMessage,
	storyProjectChatDetails,
	storyProjectChatFor,
	storyWorkspace,
} from "../story-app.test-support.tsx";
import { expiredConnector, expiredLinear } from "./ConnectorsNotice.test-support.ts";

/*
 * A bot's chat as the app shows it: the sidebar with the projects' chats and bots beside it, the
 * header across the top, and the chat with its composer. On a phone the chat
 * takes the screen, under a compact header with Back to the list.
 */

function said(id: string, by: "you" | "bot", text: string, at: string): Message {
	return storyMessage({
		id,
		chatId: storyChatFor(growthDesk).id,
		by: by === "you" ? "you" : growthDesk,
		text,
		at,
	});
}

const saidInChat: Message[] = [
	said(
		"01",
		"bot",
		"Overnight outbound queued 38 leads and six have already replied.",
		"2026-09-18T06:04:00.000Z",
	),
	said(
		"02",
		"bot",
		"The two Northwind accounts both asked for pricing. Want me to draft replies?",
		"2026-09-18T06:04:30.000Z",
	),
	said("03", "you", "Yes please. Keep them short.", "2026-09-18T06:06:00.000Z"),
	said(
		"04",
		"bot",
		"Drafted both. They're in your outbox for a last look.",
		"2026-09-18T06:07:00.000Z",
	),
];

const meta = preview.meta({
	title: "Views/Chat",
	tags: ["ai-generated"],
	parameters: { layout: "fullscreen" },
	beforeEach({ msw }) {
		localStorage.clear();
		msw.use(...appHandlers({ messages: { [growthDesk.id]: saidInChat } }));
	},
	render: () => <StoryApp path={chatPath(growthDesk)} />,
});

/** A bot's chat beside the sidebar, headed by its title after its bot, with Resolve in its header. */
export const Chat = meta.story({
	play: async ({ canvas }) => {
		const log = await canvas.findByRole("log", { name: "Chat messages" });
		await expect(await within(log).findByText(/Drafted both/)).toBeInTheDocument();
		await expect(
			await canvas.findByRole("heading", { name: `Working with ${growthDesk.name}`, level: 1 }),
		).toBeVisible();
		await expect(canvas.getByRole("button", { name: "Resolve" })).toBeVisible();
	},
});

const chatWithHistory = Array.from({ length: 24 }, (_, index) =>
	said(
		(index + 32).toString(16),
		index % 2 === 0 ? "you" : "bot",
		`Outbound review ${index + 1}: check the account before drafting a reply.`,
		new Date(Date.UTC(2026, 8, 18, 6, index)).toISOString(),
	),
);

const historyHandlers = () => appHandlers({ messages: { [growthDesk.id]: chatWithHistory } });

async function chatViewport(canvas: { findByRole: typeof screen.findByRole }) {
	const log = await canvas.findByRole("log", { name: "Chat messages" });
	const viewport = log.parentElement;
	if (!viewport) throw new Error("Chat messages have no scroll viewport");
	await waitFor(() => expect(viewport.scrollHeight).toBeGreaterThan(viewport.clientHeight));
	return viewport;
}

const distanceFromLatest = (viewport: HTMLElement) =>
	viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop;

async function scrollBack(viewport: HTMLElement) {
	const scrolled = new Promise<void>((resolve) =>
		viewport.addEventListener("scroll", () => resolve(), { once: true }),
	);
	viewport.scrollTop = 0;
	await scrolled;
}

const thinking = [
	"Compare the prices each account already has.",
	"Check when the existing quotes expire.",
	"Keep the new prices in the same currency.",
	"Review any trial terms before drafting the replies.",
].join("\n\n");

/** Expanding a reply at the latest message keeps its newly revealed thinking in view. */
export const FollowsExpandedThinking = meta.story({
	beforeEach({ msw }) {
		const reply = {
			...said("fd", "bot", "Both quotes are ready.", "2026-09-18T06:24:00.000Z"),
			thinking: [{ step: 0, text: thinking }],
		};
		msw.use(...appHandlers({ messages: { [growthDesk.id]: [...chatWithHistory, reply] } }));
	},
	play: async ({ canvas, userEvent }) => {
		const viewport = await chatViewport(canvas);
		viewport.style.overflowAnchor = "none";
		await waitFor(() => expect(distanceFromLatest(viewport)).toBeLessThan(2));
		const heightWithThinkingClosed = viewport.scrollHeight;

		await userEvent.click(canvas.getByRole("button", { name: /^Thought:/ }));

		await expect(canvas.getByText(thinking, { normalizer: (text) => text })).toBeVisible();
		await waitFor(() => {
			expect(viewport.scrollHeight).toBeGreaterThan(heightWithThinkingClosed);
			expect(distanceFromLatest(viewport)).toBeLessThan(2);
		});
	},
});

function chatStream() {
	const { readable: stream, writable } = new TransformStream<Uint8Array>();
	const writer = writable.getWriter();
	const encoder = new TextEncoder();
	return {
		stream,
		emit: (event: StreamEvent) =>
			writer.write(encoder.encode(`data: ${JSON.stringify(event)}\n\n`)),
	};
}

function chatEvents(stream: ReadableStream<Uint8Array>) {
	return http.get(
		`${API}/chats/:chatId/events`,
		() => new HttpResponse(stream, { headers: { "content-type": "text/event-stream" } }),
	);
}

/** A reader at the foot of the chat keeps seeing the bot's reply as it arrives. */
export const FollowsTheReply = meta.story({
	loaders: [chatStream],
	beforeEach({ msw, loaded }) {
		msw.use(chatEvents(loaded.stream), ...historyHandlers());
	},
	play: async ({ canvas, loaded }) => {
		const viewport = await chatViewport(canvas);
		await waitFor(() => expect(distanceFromLatest(viewport)).toBeLessThan(2));
		const writing = {
			...said("fe", "bot", "Checking the Northwind accounts.", "2026-09-18T06:25:00.000Z"),
			status: "writing" as const,
		};
		const beforeWriting = viewport.scrollTop;
		await loaded.emit(streamEvent("message.created", { chatId: writing.chatId, message: writing }));
		await canvas.findByRole("status", { name: `${growthDesk.name} is typing` });
		await waitFor(() => {
			expect(viewport.scrollTop).toBeGreaterThan(beforeWriting);
			expect(distanceFromLatest(viewport)).toBeLessThan(2);
		});

		const content = [
			"Both Northwind accounts are ready to contact.",
			"Start with the team that already asked for a quote.",
			"Send the pricing comparison in a separate note.",
			"Ask whether either team needs a trial workspace.",
		].join("\n\n");
		const beforeCompletion = viewport.scrollTop;
		await loaded.emit(
			streamEvent("message.completed", {
				chatId: writing.chatId,
				messageId: writing.id,
				content,
				status: "complete",
				finishedAt: "2026-09-18T06:26:00.000Z",
			}),
		);
		await canvas.findByText("Ask whether either team needs a trial workspace.");
		await waitFor(() => {
			expect(viewport.scrollTop).toBeGreaterThan(beforeCompletion);
			expect(distanceFromLatest(viewport)).toBeLessThan(2);
		});
	},
});

const research: Message = {
	...said("fa", "bot", "I’ll check the two pricing pages.", "2026-09-18T06:25:00.000Z"),
	status: "writing",
};

function pageRequest(id: string, url: string): ToolCallPart {
	return {
		type: "tool_call",
		id: `0199a3a0-0000-7000-8000-0000000008${id}`,
		tool: "web_fetch",
		input: { url },
		output: null,
		error: null,
		status: "awaiting_approval",
		atOffset: research.content.length,
		startedAt: research.createdAt,
		finishedAt: null,
		approval: {
			id: `approval-${id}`,
			status: "pending",
			approvers: "chat",
			canRememberWebPages: true,
			decidedAt: null,
			decidedByName: null,
		},
	};
}

const monthly = pageRequest("01", "https://example.com/pricing/monthly");
const annual = pageRequest("02", "https://example.com/pricing/annual?currency=USD&region=us");

/** A tool request arrives in an earlier reply while the member reads back through the chat. */
export const ApprovalAboveTheDraft = meta.story({
	loaders: [chatStream],
	beforeEach({ msw, loaded }) {
		const newer = said("fb", "you", "Include the cost per seat, too.", "2026-09-18T06:26:00.000Z");
		const reply = { ...research };
		let pages = [monthly, annual];
		msw.use(
			chatEvents(loaded.stream),
			http.get(`${API}/projects/:projectId/files`, () => HttpResponse.json([])),
			http.post(`${API}/tool-calls/:id/approval`, async ({ params, request }) => {
				const { decision } = (await request.json()) as ToolApprovalDecision;
				pages =
					decision === "allow_once" || decision === "deny"
						? pages.filter((call) => call.id !== params.id)
						: [];
				reply.parts = [...research.parts, ...pages];
				if (!pages.length) reply.status = "complete";
				return new HttpResponse(null, { status: 202 });
			}),
			...appHandlers({ messages: { [growthDesk.id]: [...chatWithHistory, reply, newer] } }),
		);
	},
	play: async ({ canvas, loaded, userEvent }) => {
		const viewport = await chatViewport(canvas);
		const log = canvas.getByRole("log", { name: "Chat messages" });
		const composer = canvas.getByRole("textbox", { name: /^Message / });
		await waitFor(() => {
			expect(distanceFromLatest(viewport)).toBeLessThan(2);
			expect(within(log).getByText("Include the cost per seat, too.")).toBeVisible();
		});
		await scrollBack(viewport);
		for (const toolCall of [monthly, annual]) {
			await loaded.emit(
				streamEvent("tool_call.updated", {
					chatId: research.chatId,
					messageId: research.id,
					toolCall,
				}),
			);
		}
		const request = await canvas.findByRole("region", { name: "Approval request: Read web pages" });
		await expect(log).not.toContainElement(request);
		await expect(viewport.scrollTop).toBe(0);
		await expect(request.getBoundingClientRect().top).toBeGreaterThanOrEqual(
			viewport.getBoundingClientRect().top,
		);
		await expect(request.getBoundingClientRect().bottom).toBeLessThanOrEqual(
			composer.getBoundingClientRect().top,
		);
		await expect(request).toHaveTextContent("https://example.com/pricing/monthly");
		// Bringing the phone tabs back mid-tap would move the button out from under the finger.
		await userEvent.click(composer);
		await userEvent.click(await canvas.findByRole("button", { name: "Next request" }));
		await expect(composer).toHaveFocus();
		const previous = canvas.getByRole("button", { name: "Previous request" });
		previous.focus();
		await userEvent.keyboard("{Enter}");
		await expect(previous).toHaveFocus();
		await expect(canvas.getByText("1 of 2")).toBeVisible();
		await userEvent.keyboard("{Enter}");
		await expect(canvas.getByText("2 of 2")).toBeVisible();
		await expect(canvas.getByText(/https:\/\/example.com\/pricing\/annual/)).toBeVisible();
		await userEvent.click(canvas.getByRole("button", { name: /More ways to allow/ }));
		await waitFor(() =>
			expect(screen.getByRole("menuitem", { name: /^Allow for this chat/ })).toBeVisible(),
		);
		await expect(screen.getByRole("menuitem", { name: /^Always allow/ })).toBeVisible();
		await userEvent.keyboard("{Escape}");
		await userEvent.click(await canvas.findByRole("button", { name: "Go to latest" }));
		await waitFor(() => expect(distanceFromLatest(viewport)).toBeLessThan(2));
		await expect(canvas.getByRole("button", { name: "Allow once" })).toBeVisible();
	},
});

/** A reader keeps their place in chat history when a phone’s keyboard opens below it. */
export const FollowsWhenTheViewportShrinks = meta.story({
	globals: { theme: "light", viewport: { value: "iphone12", isRotated: false } },
	beforeEach({ msw }) {
		msw.use(...historyHandlers());
	},
	render: () => (
		<div data-testid="phone-frame">
			<StoryApp path={chatPath(growthDesk)} />
		</div>
	),
	play: async ({ canvas }) => {
		const viewport = await chatViewport(canvas);
		await waitFor(() => expect(distanceFromLatest(viewport)).toBeLessThan(2));
		const fullHeight = viewport.clientHeight;
		viewport.style.overflowAnchor = "none";
		await scrollBack(viewport);
		const distanceBeforeResize = distanceFromLatest(viewport);
		await expect(distanceBeforeResize).toBeGreaterThan(fullHeight);

		canvas.getByTestId("phone-frame").style.setProperty("--visible-height", "340px");

		await waitFor(() => {
			expect(viewport.clientHeight).toBeLessThan(fullHeight);
			expect(distanceFromLatest(viewport)).toBeCloseTo(distanceBeforeResize, 0);
		});
	},
});

/** Sending while reading older messages brings the new message into view before and after the API answers. */
export const SendingReturnsToLatest = meta.story({
	loaders: [() => ({ sendResponse: Promise.withResolvers<void>() })],
	beforeEach({ msw, loaded }) {
		const messages = [...chatWithHistory];
		msw.use(
			http.post(`${API}/chats/:chatId/messages`, async ({ request }) => {
				const sent = (await request.json()) as { retryKey: string; message: string };
				const message = {
					...said("ff", "you", sent.message, "2026-09-18T06:30:00.000Z"),
					retryKey: sent.retryKey,
				};
				await loaded.sendResponse.promise;
				messages.push(message);
				return HttpResponse.json(message, { status: 201 });
			}),
			...appHandlers({ messages: { [growthDesk.id]: messages } }),
		);
	},
	play: async ({ canvas, loaded, userEvent }) => {
		const viewport = await chatViewport(canvas);
		await waitFor(() => expect(distanceFromLatest(viewport)).toBeLessThan(2));
		viewport.style.overflowAnchor = "none";
		const composer = canvas.getByRole("textbox", { name: `Message ${growthDesk.name}` });
		await userEvent.type(composer, "Please send the draft tomorrow.");
		await scrollBack(viewport);
		await expect(distanceFromLatest(viewport)).toBeGreaterThan(viewport.clientHeight);

		try {
			await userEvent.click(canvas.getByRole("button", { name: "Send message" }));
			await canvas.findByText("Please send the draft tomorrow.");
			await waitFor(() => expect(distanceFromLatest(viewport)).toBeLessThan(2));

			await scrollBack(viewport);
			await expect(distanceFromLatest(viewport)).toBeGreaterThan(viewport.clientHeight);
		} finally {
			loaded.sendResponse.resolve();
		}
		await waitFor(() => expect(distanceFromLatest(viewport)).toBeLessThan(2));
	},
});

/** Reading back from the latest message offers Go to latest above the composer; at the latest there's none. */
export const ReadingBackOffersGoToLatest = meta.story({
	beforeEach({ msw }) {
		msw.use(...historyHandlers());
	},
	play: async ({ canvas }) => {
		const viewport = await chatViewport(canvas);
		await waitFor(() => {
			expect(distanceFromLatest(viewport)).toBeLessThan(2);
			expect(canvas.queryByRole("button", { name: "Go to latest" })).toBeNull();
		});

		await scrollBack(viewport);

		await expect(await canvas.findByRole("button", { name: "Go to latest" })).toBeVisible();
	},
});

/** Go to latest pressed from the keyboard brings back the latest message and hands it the focus. */
export const GoToLatestFromTheKeyboard = meta.story({
	beforeEach({ msw }) {
		msw.use(...historyHandlers());
	},
	play: async ({ canvas, userEvent }) => {
		const viewport = await chatViewport(canvas);
		await waitFor(() => expect(distanceFromLatest(viewport)).toBeLessThan(2));
		const latest = within(viewport)
			.getByText(/^Outbound review 24:/)
			.closest("[data-message-id]");
		await scrollBack(viewport);

		(await canvas.findByRole("button", { name: "Go to latest" })).focus();
		await userEvent.keyboard("{Enter}");

		await waitFor(() => expect(latest).toHaveFocus());
		await waitFor(() => {
			expect(distanceFromLatest(viewport)).toBeLessThan(2);
			expect(canvas.queryByRole("button", { name: "Go to latest" })).toBeNull();
		});
	},
});

/**
 * A connector whose sign-in expired: the composer says the bot can't use it,
 * with a sign-in straight from there. Closing
 * it puts it away.
 */
export const SignInExpired = meta.story({
	beforeEach({ msw }) {
		msw.use(...connectorHandlers([expiredLinear]));
	},
	play: async ({ canvas }) => {
		const said = await canvas.findByText("Growth Desk can't use Linear until you sign in again.");
		await expect(said).toBeVisible();
		const notice = said.closest("p")?.parentElement;
		if (!notice) throw new Error("The notice is not a strip of its own");
		await expect(within(notice).getByRole("button", { name: "Sign in to Linear" })).toBeVisible();
		await userEvent.click(canvas.getByRole("button", { name: "Dismiss" }));
		await expect(canvas.queryByText(/can't use Linear/)).toBeNull();
	},
});

/** Several expired at once: counted rather than named, with the bot's connectors a click away. */
export const SignInsExpired = meta.story({
	beforeEach({ msw }) {
		msw.use(
			...connectorHandlers([
				expiredLinear,
				expiredConnector(2, "Notion", "https://mcp.notion.com/mcp"),
				expiredConnector(3, "Asana", "https://mcp.asana.com/sse"),
			]),
		);
	},
	play: async ({ canvas }) => {
		await expect(
			await canvas.findByText(`${growthDesk.name} can't use 3 connectors until you sign in again.`),
		).toBeVisible();
		await expect(canvas.getByRole("link", { name: "Open connectors" })).toHaveAttribute(
			"href",
			`/${storyWorkspace.slug}/bots/${growthDesk.handle}/connectors`,
		);
	},
});

/** Replying while a sign-in is expired: the two strips stack, the reply's nearest the draft. */
export const SignInExpiredWhileReplying = meta.story({
	beforeEach({ msw }) {
		msw.use(...connectorHandlers([expiredLinear]));
	},
	play: async ({ canvas }) => {
		const log = await canvas.findByRole("log", { name: "Chat messages" });
		const message = (await within(log).findByText(/Drafted both/)).closest("article");
		if (!message) throw new Error("The bot's message is not a message row");
		within(message).getByRole("button", { name: "Reply" }).focus();
		await userEvent.keyboard("{Enter}");
		const notice = await canvas.findByText(/can't use Linear/);
		const replying = await canvas.findByText(/Replying to/);
		await expect(
			notice.compareDocumentPosition(replying) & Node.DOCUMENT_POSITION_FOLLOWING,
		).toBeTruthy();
		// The reply is kept as the chat's draft, so it is let go of for the stories after this one.
		await userEvent.click(canvas.getByRole("button", { name: /^Stop replying to / }));
	},
});

/** Someone who can't manage the bot's connectors is told who can fix it, with nothing to press. */
export const SignInExpiredForSomeoneWhoCannotSignIn = meta.story({
	beforeEach({ msw }) {
		msw.use(
			...connectorHandlers([expiredLinear]),
			...appHandlers({
				messages: { [growthDesk.id]: saidInChat },
				bots: storyBots.map((bot) =>
					bot.id === growthDesk.id
						? {
								...bot,
								permissions: {
									...bot.permissions,
									resources: { ...bot.permissions.resources, manageConnectors: false },
								},
							}
						: bot,
				),
			}),
		);
	},
	play: async ({ canvas }) => {
		await expect(
			await canvas.findByText(
				"Growth Desk can't use Linear until someone who manages it signs in again.",
			),
		).toBeVisible();
		await expect(canvas.queryByRole("button", { name: "Sign in to Linear" })).toBeNull();
	},
});

/** On a phone the strip says only what happened, so it keeps to one line beside its button. */
export const SignInExpiredOnAPhone = meta.story({
	globals: { viewport: { value: "iphone12", isRotated: false } },
	beforeEach({ msw }) {
		msw.use(...connectorHandlers([expiredLinear]));
	},
	play: async ({ canvas }) => {
		await expect(await canvas.findByText("Linear's sign-in expired.")).toBeVisible();
		await expect(canvas.getByRole("button", { name: "Sign in to Linear" })).toHaveTextContent(
			"Sign in",
		);
	},
});

function membersReachingRevenue(...others: MemberParticipant[]) {
	return http.get(`${API}/projects/${revenue.id}/members-reaching`, () =>
		HttpResponse.json([
			testMember(storyMember),
			testMember({ id: "0199a3a0-0000-7000-8000-000000000013", name: "Gary Lum" }),
			testMember({ id: "0199a3a0-0000-7000-8000-000000000014", name: "Lorraine Delgado" }),
			...others,
		]),
	);
}

/** A new project chat shows who can take part and which bot will answer first. */
export const ProjectOpensNewChat = meta.story({
	beforeEach({ msw }) {
		msw.use(membersReachingRevenue());
	},
	render: () => <StoryApp path={`/${storyWorkspace.slug}/projects/${revenue.slug}`} />,
	play: async ({ canvas, userEvent }) => {
		await expect(await canvas.findByText(`Start a chat in ${revenue.name}`)).toBeVisible();
		await expect(
			await canvas.findByRole("group", { name: /Gary Lum.*Growth Desk.*Lead Researcher/ }),
		).toBeVisible();
		const hint = await canvas.findByText("Growth Desk will reply here.");
		await expect(hint).toHaveAttribute("role", "status");
		const draft = canvas.getByRole("textbox", { name: "Message Revenue" });
		await userEvent.click(draft);
		await userEvent.paste(`@${leadResearcher.handle} check the forecast`);
		await waitFor(() => expect(hint).toHaveTextContent("Lead Researcher will reply here."));
		await expect(draft).toHaveAccessibleDescription("Shared with Revenue");
		await userEvent.click(canvas.getByRole("button", { name: "New project chat" }));
		await expect(draft).toHaveFocus();
		await expect(draft).toHaveTextContent("check the forecast");
		await userEvent.clear(draft);
		await waitFor(() => expect(hint).toHaveTextContent("Growth Desk will reply here."));
		const list = await canvas.findByRole("region", { name: "Chats" });
		await expect(await within(list).findByRole("link", { name: /^Planning/ })).not.toHaveAttribute(
			"aria-current",
		);
	},
});

/** Mentioning a bot changes who replies, while all project members and bots retain access. */
export const ProjectChatAccess = meta.story({
	beforeEach({ msw }) {
		msw.use(membersReachingRevenue());
	},
	render: () => <StoryApp path={`/${storyWorkspace.slug}/projects/${revenue.slug}/new`} />,
	play: async ({ canvas, userEvent }) => {
		const draft = await canvas.findByRole("textbox", { name: "Message Revenue" });
		await userEvent.click(draft);
		await userEvent.paste(`@${leadResearcher.handle} check the forecast`);
		await expect(await canvas.findByText("Lead Researcher will reply here.")).toBeVisible();
		await userEvent.click(
			canvas.getByRole("button", { name: /Shared with Revenue.*Who can read/ }),
		);
		const dialog = await screen.findByRole("dialog", { name: "Who can read this chat?" });
		await expect(dialog).toHaveAccessibleDescription(
			/public project.*join later.*earlier messages/,
		);
		const readers = within(dialog);
		await waitFor(() => expect(readers.getByText("Gary Lum")).toBeVisible());
		await expect(readers.getByText("You")).toBeVisible();
		await expect(readers.getByText(growthDesk.name)).toBeVisible();
		await expect(readers.getByText(leadResearcher.name)).toBeVisible();
		await expect(readers.getByText("Default")).toBeVisible();
	},
});

/** A private project can have members and no bots. Later additions can read its history too. */
export const PrivateProjectChatAccess = meta.story({
	globals: { viewport: { value: "iphone12", isRotated: false } },
	beforeEach({ msw }) {
		msw.use(
			membersReachingRevenue(),
			...appHandlers({
				projects: [{ ...revenue, visibility: "private", botCount: 0, leadBotId: null }],
				bots: [],
			}),
		);
	},
	render: () => (
		<StoryApp
			path={`/${storyWorkspace.slug}/projects/${revenue.slug}/${storyProjectChatFor(revenue).id}`}
		/>
	),
	play: async ({ canvas, userEvent }) => {
		await userEvent.click(await canvas.findByRole("button", { name: /Shared with Revenue/ }));
		const dialog = await screen.findByRole("dialog", { name: "Who can read this chat?" });
		await expect(dialog).toHaveAccessibleDescription(
			/private project.*must be added.*earlier messages/,
		);
		await waitFor(() => expect(within(dialog).getByText("Gary Lum")).toBeVisible());
		await expect(within(dialog).queryByText("Project bots")).not.toBeInTheDocument();
	},
});

/** If the members can't be loaded, don't present the bots alone as the full audience. */
export const RetryChatAccess = meta.story({
	beforeEach({ msw }) {
		msw.use(
			http.get(`${API}/projects/${revenue.id}/members-reaching`, () =>
				HttpResponse.json({ _tag: "Forbidden", message: "Access denied." }, { status: 403 }),
			),
		);
	},
	render: () => (
		<StoryApp
			path={`/${storyWorkspace.slug}/projects/${revenue.slug}/${storyProjectChatFor(revenue).id}`}
		/>
	),
	play: async ({ canvas, userEvent, msw }) => {
		await userEvent.click(await canvas.findByRole("button", { name: /Shared with Revenue/ }));
		const readers = within(await screen.findByRole("dialog", { name: "Who can read this chat?" }));
		await expect(await readers.findByRole("alert")).toHaveTextContent(/couldn.t load everyone/i);
		await expect(readers.queryByText("Project bots")).not.toBeInTheDocument();
		msw.use(membersReachingRevenue());
		await userEvent.click(readers.getByRole("button", { name: "Try again" }));
		await expect(await readers.findByText("Gary Lum")).toBeVisible();
		await expect(readers.getByText(growthDesk.name)).toBeVisible();
	},
});

/** On a phone, the member count leaves room for the bots and the reply hint clears the tabs. */
export const NewProjectChatOnAPhone = meta.story({
	globals: { viewport: { value: "iphone12", isRotated: false } },
	beforeEach({ msw }) {
		msw.use(
			membersReachingRevenue(
				testMember({ id: "0199a3a0-0000-7000-8000-000000000012", name: "Jay Young" }),
			),
		);
	},
	render: () => <StoryApp path={`/${storyWorkspace.slug}/projects/${revenue.slug}/new`} />,
	play: async ({ canvas }) => {
		const faces = await canvas.findByRole("group", { name: /Gary Lum.*Lead Researcher/ });
		await expect(within(faces).getByText("+1")).toBeVisible();
		const hint = await canvas.findByText("Growth Desk will reply here.");
		const tabs = await canvas.findByRole("navigation", { name: "Tabs" });
		await expect(hint.getBoundingClientRect().bottom).toBeLessThanOrEqual(
			tabs.getBoundingClientRect().top,
		);
	},
});

/** The project's members, writing to each other: a chat with no bot in it, addressed to the project. */
const projectChat: Message[] = [
	{
		...said(
			"21",
			"you",
			"Northwind signed. Thanks for the push, everyone.",
			"2026-09-18T06:12:00.000Z",
		),
		chatId: storyProjectChatFor(revenue).id,
	},
	{
		...said("22", "you", "Drinks on Friday?", "2026-09-18T06:13:00.000Z"),
		chatId: storyProjectChatFor(revenue).id,
		author: testMember({ id: "0199a3a0-0000-7000-8000-000000000012", name: "Jay Young" }),
	},
];

/**
 * A project's chat: everyone in the project, no bot, and a composer addressed to the
 * project; its Details hold who is in it and its files.
 */
export const ProjectChat = meta.story({
	beforeEach({ msw }) {
		msw.use(...appHandlers({ projectChatMessages: { [revenue.id]: projectChat } }));
	},
	render: () => (
		<StoryApp
			path={`/${storyWorkspace.slug}/projects/${revenue.slug}/${storyProjectChatFor(revenue).id}`}
		/>
	),
	play: async ({ canvas }) => {
		const log = await canvas.findByRole("log", { name: "Chat messages" });
		await expect(await within(log).findByText(/Drinks on Friday/)).toBeInTheDocument();
		await expect(canvas.getByRole("heading", { name: "Planning", level: 1 })).toBeInTheDocument();
		await expect(canvas.getByRole("textbox", { name: "Message Planning" })).toBeInTheDocument();
		await expect(canvas.getByRole("button", { name: "Details" })).toBeInTheDocument();
	},
});

/** Before anyone writes in a project chat, its name and who can read it are visible. */
export const ProjectChatEmpty = meta.story({
	render: () => (
		<StoryApp
			path={`/${storyWorkspace.slug}/projects/${revenue.slug}/${storyProjectChatFor(revenue).id}`}
		/>
	),
	play: async ({ canvas }) => {
		const log = await canvas.findByRole("log", { name: "Chat messages" });
		await expect(await canvas.findByRole("heading", { name: "Planning", level: 1 })).toBeVisible();
		await expect(
			within(log).getByText(`Current and future members of ${revenue.name} can read this chat.`),
		).toBeVisible();
	},
});

const failingAutomation = {
	id: "0199a3a0-0000-7000-8000-0000000003b1",
	feed: "0199a3a0-0000-7000-8000-0000000003b2",
	runs: ["0199a3a0-0000-7000-8000-0000000003b3", "0199a3a0-0000-7000-8000-0000000003b4"],
};

/** The automation's feed, with its two failed runs and the line saying it paused itself. */
function failingAutomationHandlers(deleted = false) {
	const feed = {
		...storyChatDetails(growthDesk),
		chat: {
			...storyChatDetails(growthDesk).chat,
			id: failingAutomation.feed,
			rootChatId: failingAutomation.feed,
			kind: "automation_feed" as const,
			title: "Overnight outbound",
		},
		automation: {
			id: failingAutomation.id,
			projectId: growthDesk.defaultProjectId,
			state: "paused" as const,
			failed: !deleted,
			pausedAfterFailures: true,
		},
	};
	const run = (id: string, at: string) => ({
		kind: "run",
		id,
		chatId: id,
		automationName: "Overnight outbound",
		triggerKind: "routine",
		state: "failed",
		error: "Gmail refused the connection: the token has expired.",
		reply: null,
		createdAt: at,
	});
	return [
		http.get(`${API}/projects/${growthDesk.defaultProjectId}/automations`, () =>
			HttpResponse.json(
				deleted
					? []
					: [
							{
								...feed.automation,
								workspaceId: growthDesk.workspaceId,
								name: feed.chat.title,
								instructions: "Check overnight activity.",
								targetBotId: null,
								triggers: [],
								createdById: null,
								createdAt: feed.chat.createdAt,
								updatedAt: feed.chat.updatedAt,
							},
						],
			),
		),
		http.get(`${API}/chats/${failingAutomation.feed}`, () => HttpResponse.json(feed)),
		http.get(`${API}/chats/${failingAutomation.feed}/messages`, () =>
			HttpResponse.json({
				items: [
					run(failingAutomation.runs[0] as string, "2026-09-17T06:00:00.000Z"),
					run(failingAutomation.runs[1] as string, "2026-09-18T06:00:00.000Z"),
					{
						kind: "automation_paused",
						id: failingAutomation.id,
						createdAt: "2026-09-18T06:01:00.000Z",
					},
				],
				nextCursor: null,
			}),
		),
		...appHandlers(),
	];
}

/** The feed is Growth Desk's own, as the automation is in its default project. */
const failingAutomationFeed = () => (
	<StoryApp
		path={`/${storyWorkspace.slug}/bots/${growthDesk.handle}/chats/${failingAutomation.feed}`}
	/>
);

/**
 * An automation whose last two runs failed, each its own run with why it failed;
 * the latest offers Retry and the way to fix its connector, and a line says
 * the automation paused itself, which its switch shows.
 */
export const FailingAutomation = meta.story({
	beforeEach({ msw }) {
		msw.use(...failingAutomationHandlers());
	},
	render: failingAutomationFeed,
	play: async ({ canvas }) => {
		const log = await canvas.findByRole("log", { name: "Chat messages" });
		const failures = await within(log).findAllByRole("article", { name: /: Failed$/ });
		await expect(failures).toHaveLength(2);
		await expect(
			within(failures[0] as HTMLElement).queryByRole("button", { name: "Retry" }),
		).toBeNull();
		await expect(
			await within(failures[1] as HTMLElement).findByRole("button", { name: "Retry" }),
		).toBeVisible();
		await expect(within(log).getAllByText(/^Run (today|yesterday|on )/)).toHaveLength(2);
		await expect(
			within(log).getByText("Paused after two failed runs in a row."),
		).toBeInTheDocument();
		await openDetails(canvas, "Automation");
		await expect(await canvas.findByRole("switch", { name: "Automation on" })).not.toBeChecked();
	},
});

/** Opening a saved link after deletion still shows past runs, without actions that could restart them. */
export const DeletedAutomation = meta.story({
	beforeEach({ msw }) {
		msw.use(...failingAutomationHandlers(true));
	},
	render: failingAutomationFeed,
	play: async ({ canvas }) => {
		const log = await canvas.findByRole("log", { name: "Chat messages" });
		await expect(await within(log).findAllByRole("article", { name: /: Failed$/ })).toHaveLength(2);
		await expect(within(log).queryByRole("button", { name: "Retry" })).toBeNull();
		await openDetails(canvas, "Automation");
		await expect(await canvas.findByText("Automation not found")).toBeVisible();
		await expect(canvas.queryByRole("button", { name: "Start a run" })).toBeNull();
	},
});

const failedRunError = "Gmail refused the connection: the token has expired.";

/**
 * A notification opens the failed run's chat, where a member can ask what
 * happened: the automation's name over how the run went, what it asked as the
 * chat's first message, and the bot's failed reply saying why.
 */
export const RunOpenedFromNotification = meta.story({
	beforeEach({ msw }) {
		const chatId = failingAutomation.runs[0] as string;
		const details = storyChatDetails(growthDesk);
		const at = "2026-09-17T06:00:00.000Z";
		const run: Run = {
			id: "0199a3a0-0000-7000-8000-0000000003b5",
			automationId: failingAutomation.id,
			workspaceId: details.chat.workspaceId,
			botId: growthDesk.id,
			chatId,
			rootChatId: failingAutomation.feed,
			automationName: "Overnight outbound",
			instructions: "Check overnight outbound mail.",
			trigger: { kind: "routine", scheduledAt: at, acceptedAt: at },
			state: "failed",
			error: failedRunError,
			posted: false,
			acceptedAt: at,
			startedAt: at,
			finishedAt: at,
			resolvedAt: null,
		};
		const asked: Message = {
			...storyMessage({ id: "b1", chatId, by: growthDesk, text: run.instructions, at }),
			author: {
				kind: "automation_trigger",
				runId: run.id,
				automationName: run.automationName,
				triggerKind: "routine",
			},
		};
		const reply: Message = {
			...storyMessage({
				id: "b2",
				chatId,
				by: growthDesk,
				text: "I started on the overnight mail but couldn't read it.",
				at,
			}),
			status: "failed",
			error: failedRunError,
		};
		msw.use(
			http.get(`${API}/chats/${chatId}`, () =>
				HttpResponse.json({
					...details,
					chat: {
						...details.chat,
						id: chatId,
						rootChatId: run.rootChatId,
						kind: "run",
						// As a run's chat is stored: the automation's name and when the run began.
						title: `${run.automationName} - ${at}`,
					},
					automationRun: run,
				}),
			),
			http.get(`${API}/chats/${chatId}/messages`, () =>
				HttpResponse.json({
					items: [asked, reply].map((message) => ({ kind: "message", message })),
					nextCursor: null,
				}),
			),
			...appHandlers(),
		);
	},
	render: () => <StoryApp path={`/${storyWorkspace.slug}/chats/${failingAutomation.runs[0]}`} />,
	play: async ({ canvas }) => {
		await expect(
			await canvas.findByRole("heading", { level: 1, name: "Overnight outbound" }),
		).toBeVisible();
		await expect(canvas.queryByText(/Overnight outbound - /)).toBeNull();
		const log = await canvas.findByRole("log", { name: "Chat messages" });
		const opening = await within(log).findByRole("article", { name: /^Overnight outbound, / });
		await expect(within(opening).getByText("Check overnight outbound mail.")).toBeVisible();
		// Why it failed is said once, under the reply that failed.
		await expect(within(log).getAllByText(failedRunError)).toHaveLength(1);
		await expect(
			await canvas.findByRole("textbox", { name: `Message ${growthDesk.name} about this run` }),
		).toBeVisible();
		// Resolved as a project's chat is, from its header.
		await expect(canvas.getByRole("button", { name: "Resolve" })).toBeVisible();
	},
});

const pricingChat = {
	...storyProjectChatFor(revenue),
	id: "0199a3a0-0000-7000-8000-00000000c9f1",
	title: "Pricing",
};

/**
 * A project's chat goes by its own name, listed with the project's other
 * chats. A Manager can rename it or review what deleting it would remove.
 */
export const NamedChat = meta.story({
	beforeEach({ msw }) {
		const messages = projectChat.map((message) => ({ ...message, chatId: pricingChat.id }));
		const details = storyProjectChatDetails(revenue, storyBots, messages);
		msw.use(
			http.get(`${API}/projects/${revenue.id}/files`, () => HttpResponse.json([])),
			http.get(`${API}/projects/${revenue.id}/chats`, () =>
				HttpResponse.json({
					automations: [],
					runs: [],
					chats: [listedChat(storyProjectChatFor(revenue)), listedChat(pricingChat)],
				}),
			),
			http.get(`${API}/chats/${pricingChat.id}`, () =>
				HttpResponse.json({
					...details,
					chat: {
						...details.chat,
						id: pricingChat.id,
						rootChatId: pricingChat.id,
						title: "Pricing",
					},
				}),
			),
			http.get(`${API}/chats/${pricingChat.id}/messages`, () =>
				HttpResponse.json({
					items: messages.map((message) => ({ kind: "message", message })),
					nextCursor: null,
				}),
			),
			...appHandlers(),
		);
	},
	render: () => (
		<StoryApp path={`/${storyWorkspace.slug}/projects/${revenue.slug}/${pricingChat.id}`} />
	),
	play: async ({ canvas }) => {
		await expect(await canvas.findByRole("heading", { name: "Pricing", level: 1 })).toBeVisible();
		const list = await canvas.findByRole("region", { name: "Chats" });
		await expect(await within(list).findByRole("link", { name: /^Pricing/ })).toHaveAttribute(
			"aria-current",
			"page",
		);
		await expect(canvas.getByRole("textbox", { name: "Message Pricing" })).toBeInTheDocument();
		await userEvent.click(canvas.getByRole("button", { name: "More for Pricing" }));
		await waitFor(() =>
			expect(screen.getByRole("menuitem", { name: "Rename chat" })).toBeVisible(),
		);
		await userEvent.click(screen.getByRole("menuitem", { name: "Delete chat" }));
		const dialog = await screen.findByRole("dialog", { name: "Delete “Pricing”?" });
		await expect(dialog).toHaveTextContent(/messages and raw tool results for everyone/);
		await expect(dialog).toHaveTextContent(/uploads.*version history/);
	},
});

/** `minutes` before now, as an ISO time. */
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

/**
 * Each chat's row says what its bots are doing, under its title: working on
 * a reply, waiting on an approval, or replied with one the viewer hasn't read.
 * A chat with none of these shows only who is talking in it.
 */
export const ChatStatuses = meta.story({
	beforeEach({ msw }) {
		const chat = storyProjectChatFor(revenue);
		const titled = (title: string, suffix: string) => ({
			...chat,
			id: `0199a3a0-0000-7000-8000-00000000c9${suffix}`,
			title,
		});
		msw.use(
			http.get(`${API}/projects/${revenue.id}/chats`, () =>
				HttpResponse.json({
					automations: [],
					runs: [],
					chats: [
						{
							...listedChat(titled("Deploy the pricing page", "e1")),
							status: { kind: "working", since: minutesAgo(20) },
						},
						{
							...listedChat(titled("Refund for Acme", "e2")),
							status: { kind: "waiting", since: minutesAgo(2) },
						},
						{
							...listedChat(titled("Weekly revenue report", "e3")),
							status: { kind: "replied", at: minutesAgo(1) },
						},
						listedChat(chat),
					],
				}),
			),
			...appHandlers(),
		);
	},
	render: () => <StoryApp path={`/${storyWorkspace.slug}/projects/${revenue.slug}/files`} />,
	play: async ({ canvas }) => {
		const list = await canvas.findByRole("region", { name: "Chats" });
		// Working counts in seconds, in the corner where the time was.
		await expect(await within(list).findByText(/^Working 20m \d+s$/)).toBeVisible();
		await expect(within(list).getByText("Waiting 2m")).toBeVisible();
		await expect(
			within(within(list).getByRole("link", { name: /^Weekly revenue report/ })).getByText(
				"Replied",
			),
		).toBeVisible();
	},
});

/** On a phone the project's chat takes the screen, with Back to the project's list. */
export const ProjectChatOnAPhone = meta.story({
	globals: { viewport: { value: "iphone12", isRotated: false } },
	beforeEach({ msw }) {
		msw.use(...appHandlers({ projectChatMessages: { [revenue.id]: projectChat } }));
	},
	render: () => (
		<StoryApp
			path={`/${storyWorkspace.slug}/projects/${revenue.slug}/${storyProjectChatFor(revenue).id}`}
		/>
	),
	play: async ({ canvas }) => {
		await expect(
			await canvas.findByRole("link", { name: `Back to ${revenue.name}` }),
		).toBeVisible();
	},
});

/** On a phone a project opens on its chats to pick from, rather than on one of them. */
export const ProjectOnAPhone = meta.story({
	globals: { viewport: { value: "iphone12", isRotated: false } },
	render: () => <StoryApp path={`/${storyWorkspace.slug}/projects/${revenue.slug}`} />,
	play: async ({ canvas }) => {
		await expect(
			await canvas.findByRole("heading", { name: revenue.name, level: 1 }),
		).toBeVisible();
		await expect(await canvas.findByRole("link", { name: /^Planning/ })).toBeVisible();
		await expect(canvas.queryByRole("log", { name: "Chat messages" })).toBeNull();
	},
});

/** On a phone: the chat alone, with Back to the bot it is with. */
export const Phone = meta.story({
	globals: { viewport: { value: "iphone12", isRotated: false } },
	play: async ({ canvas }) => {
		await expect(
			await canvas.findByRole("link", { name: `Back to ${growthDesk.name}` }),
		).toBeInTheDocument();
	},
});

/**
 * On a phone, a chat whose details arrive after its messages still shows the
 * messages once they do, rather than staying blank.
 */
export const PhoneDetailsAfterMessages = meta.story({
	globals: { viewport: { value: "iphone12", isRotated: false } },
	beforeEach({ msw }) {
		msw.use(
			// Answered by the app's own handler after the wait, once the messages are in.
			http.get(`${API}/chats/:chatId`, async () => {
				await delay(DETAILS_DELAY_MS);
			}),
			...appHandlers({ messages: { [growthDesk.id]: saidInChat } }),
		);
	},
	play: async ({ canvas }) => {
		const message = await canvas.findByText(
			"Drafted both. They're in your outbox for a last look.",
		);
		await waitFor(() => expect(message).toBeVisible());
	},
});

/** How long the API takes to answer a chat's details, well after its messages. */
const DETAILS_DELAY_MS = 600;

/**
 * Reply on a message's hover toolbar starts a reply: the composer names the
 * message it answers, and the message is sent quoting it.
 */
export const ReplyToAMessage = meta.story({
	beforeEach({ msw }) {
		// What is sent stays in the chat, as the API keeps it, so it is there once the chat reloads.
		const chat = [...saidInChat];
		msw.use(
			...appHandlers({ messages: { [growthDesk.id]: chat } }),
			http.post(`${API}/chats/:chatId/messages`, async ({ request }) => {
				const sent = (await request.json()) as {
					retryKey: string;
					message: string;
					replyTo?: string;
				};
				const quoted = saidInChat.find((message) => message.id === sent.replyTo);
				const reply: Message = {
					...said("10", "you", sent.message, "2026-09-18T06:08:00.000Z"),
					retryKey: sent.retryKey,
					...(quoted && {
						replyTo: { id: quoted.id, author: quoted.author, preview: quoted.content },
					}),
				};
				chat.push(reply);
				return HttpResponse.json(reply, { status: 201 });
			}),
		);
	},
	play: async ({ canvas }) => {
		const log = await canvas.findByRole("log", { name: "Chat messages" });
		const asked = (await within(log).findByText(/Want me to draft replies/)).closest("article");
		if (!asked) throw new Error("The bot's question is not a message row");
		within(asked).getByRole("button", { name: "Reply" }).focus();
		await userEvent.keyboard("{Enter}");
		const composer = canvas.getByRole("textbox", { name: `Message ${growthDesk.name}` });
		await expect(composer).toHaveFocus();
		await expect(canvas.getByRole("button", { name: /^Stop replying to / })).toBeVisible();

		await userEvent.keyboard("Only the Northwind one{Enter}");
		// Look the quote up each time: the row shown while the message sends is
		// replaced when the chat reloads, and the new one rises into place.
		await waitFor(() =>
			expect(
				within(log).getByRole("button", {
					name: /^Replying to Growth Desk: The two Northwind accounts/,
				}),
			).toBeVisible(),
		);
		await expect(canvas.queryByRole("button", { name: /^Stop replying to / })).toBeNull();
	},
});

/**
 * Reacting from a message's hover toolbar: the emoji shows under it at once
 * as yours, and clicking it takes it back.
 */
export const ReactToAMessage = meta.story({
	beforeEach({ msw }) {
		msw.use(...reactionHandlers(saidInChat.map((message) => ({ ...message }))));
	},
	play: async ({ canvas }) => {
		const log = await canvas.findByRole("log", { name: "Chat messages" });
		const asked = (await within(log).findByText(/Want me to draft replies/)).closest("article");
		if (!asked) throw new Error("The bot's question is not a message row");
		within(asked).getByRole("button", { name: "Add reaction" }).focus();
		await userEvent.keyboard("{Enter}");
		const picker = await screen.findByRole("dialog", { name: "Add reaction" });
		await waitFor(() =>
			expect(within(picker).getByRole("searchbox", { name: "Search emoji" })).toHaveFocus(),
		);
		await userEvent.keyboard("hundred points");
		// The search's only result is active once it applies, and Enter chooses it. A
		// click could miss, as the picker lays its rows out again while results arrive.
		await waitFor(() =>
			expect(within(picker).getByRole("gridcell", { name: "Hundred points" })).toHaveAttribute(
				"aria-selected",
				"true",
			),
		);
		await userEvent.keyboard("{Enter}");

		const mine = await within(asked).findByRole("button", {
			name: "💯 1: You reacted with 💯",
		});
		await expect(mine).toHaveAttribute("aria-pressed", "true");
		await userEvent.click(mine);
		await waitFor(() =>
			expect(within(asked).queryByRole("list", { name: "Reactions" })).toBeNull(),
		);
	},
});

/**
 * The chat's handlers, with reactions kept on its messages as the API keeps
 * them, so a reload still has them. A reaction added is answered once
 * `addAnswered` settles, and `onTakenBack` hears each one taken back once it is.
 */
function reactionHandlers(
	chat: Message[],
	{
		addAnswered = Promise.resolve(),
		onTakenBack = () => {},
	}: { addAnswered?: Promise<void>; onTakenBack?: () => void } = {},
) {
	const you = { id: storyMember.id, name: storyMember.name, at: "2026-09-18T06:09:00.000Z" };
	const change = (messageId: string, emoji: string, reacting: boolean) => {
		const index = chat.findIndex(({ id }) => id === messageId);
		const message = chat[index];
		if (!message) return HttpResponse.json([]);
		const others = (message.reactions ?? []).map((reaction) =>
			reaction.emoji === emoji
				? { ...reaction, members: reaction.members.filter(({ id }) => id !== you.id) }
				: reaction,
		);
		const reactions = reacting
			? others.some((reaction) => reaction.emoji === emoji)
				? others.map((reaction) =>
						reaction.emoji === emoji
							? { ...reaction, members: [...reaction.members, you] }
							: reaction,
					)
				: [...others, { emoji, members: [you] }]
			: others.filter((reaction) => reaction.members.length > 0);
		chat[index] = { ...message, reactions: reactions.length > 0 ? reactions : undefined };
		return HttpResponse.json(reactions);
	};
	return [
		...appHandlers({ messages: { [growthDesk.id]: chat } }),
		http.put(`${API}/messages/:messageId/reactions/:emoji`, async ({ params }) => {
			await addAnswered;
			return change(String(params.messageId), String(params.emoji), true);
		}),
		http.delete(`${API}/messages/:messageId/reactions/:emoji`, ({ params }) => {
			const answer = change(String(params.messageId), String(params.emoji), false);
			onTakenBack();
			return answer;
		}),
	];
}

/** Jay, who reacted 👍 to the bot's question before the viewer did. */
const jay = {
	id: "0199a3a0-0000-7000-8000-0000000005f1",
	name: "Jay Park",
	at: "2026-09-18T06:08:00.000Z",
};

/**
 * `ChangeYourMindQuickly`'s chat as its API keeps it, the add it holds until
 * the play answers it, and when the take-back has reached it: made by the
 * story's setup, read by its play.
 */
let quickChange: { chat: Message[]; answerAdd: () => void; takenBack: Promise<void> } | undefined;

/**
 * Reactions are sent in the order they were made, so clicking one on and
 * straight off again leaves it off, however slowly the API answers the first.
 */
export const ChangeYourMindQuickly = meta.story({
	beforeEach({ msw }) {
		const chat = saidInChat.map((message) =>
			/Want me to draft replies/.test(message.content)
				? { ...message, reactions: [{ emoji: "👍", members: [jay] }] }
				: { ...message },
		);
		const added = Promise.withResolvers<void>();
		const takenBack = Promise.withResolvers<void>();
		quickChange = { chat, answerAdd: added.resolve, takenBack: takenBack.promise };
		msw.use(
			...reactionHandlers(chat, {
				addAnswered: added.promise,
				onTakenBack: takenBack.resolve,
			}),
		);
	},
	play: async ({ canvas }) => {
		if (!quickChange) throw new Error("The story's setup did not run");
		const { chat, answerAdd, takenBack } = quickChange;
		const log = await canvas.findByRole("log", { name: "Chat messages" });
		const asked = (await within(log).findByText(/Want me to draft replies/)).closest("article");
		if (!asked) throw new Error("The bot's question is not a message row");
		await userEvent.click(within(asked).getByRole("button", { name: /^👍/ }));
		// Taken back while the API has still not answered the add.
		await userEvent.click(
			await within(asked).findByRole("button", {
				name: "👍 2: Jay Park and You reacted with 👍",
			}),
		);
		await within(asked).findByRole("button", { name: "👍 1: Jay Park reacted with 👍" });

		answerAdd();
		await takenBack;

		const askedId = asked.getAttribute("data-message-id");
		await expect(chat.find(({ id }) => id === askedId)?.reactions).toEqual([
			{ emoji: "👍", members: [jay] },
		]);
		const thumbs = await within(asked).findByRole("button", {
			name: "👍 1: Jay Park reacted with 👍",
		});
		await expect(thumbs).toHaveAttribute("aria-pressed", "false");
	},
});

/**
 * Opens the chat's Details once the chat has loaded, and returns them.
 * The Details button is drawn while the chat loads and drawn again once it
 * has, so it is found only after; and Details may already be open, as a wide
 * screen opens them unless this browser last closed them, so it is pressed
 * only when they are closed.
 */
async function openDetails(
	canvas: ReturnType<typeof within>,
	name = "Details",
): Promise<HTMLElement> {
	await canvas.findByRole("log", { name: "Chat messages" });
	const toggle = canvas.getByRole("button", { name: /^Details( for .+)?$/ });
	if (toggle.getAttribute("aria-pressed") !== "true") await userEvent.click(toggle);
	return canvas.findByRole("complementary", { name });
}

/** Details open beside the chat: the bot's card, who has written and what it can use. */
export const Details = meta.story({
	play: async ({ canvas }) => {
		await expect(await openDetails(canvas)).toBeInTheDocument();
	},
});

/** On a phone, tapping the chat's title opens Details over the whole screen, header and all. */
export const DetailsOnAPhone = meta.story({
	globals: { viewport: { value: "iphone12", isRotated: false } },
	play: async ({ canvas }) => {
		await userEvent.click(
			await canvas.findByRole("button", { name: `Details for ${storyChatFor(growthDesk).title}` }),
		);
		await expect(await canvas.findByRole("complementary", { name: "Details" })).toBeInTheDocument();
	},
});

/** On a tablet there is no room beside the chat, so Details slides over it from the right. */
export const DetailsOnATablet = meta.story({
	globals: { viewport: { value: "ipad11p", isRotated: false } },
	play: async ({ canvas }) => {
		await userEvent.click(await canvas.findByRole("button", { name: "Details" }));
		await expect(await canvas.findByRole("complementary", { name: "Details" })).toBeInTheDocument();
		await expect(canvas.getByRole("log", { name: "Chat messages" })).toBeInTheDocument();
	},
});

const API = import.meta.env.VITE_API_URL as string;

/** Growth Desk with the computer on, in a workspace that has computers. */
const computerHandlers = (messages: Message[], permissions = growthDesk.permissions) => [
	// Before the app's own handlers, whose default has no computers.
	http.get(`${import.meta.env.VITE_API_URL}/workspaces/:workspace/computer-providers/access`, () =>
		HttpResponse.json({ enabled: true }),
	),
	...appHandlers({
		bots: storyBots.map((bot) =>
			bot.id === growthDesk.id ? { ...bot, usesComputer: true, permissions } : bot,
		),
		messages: { [growthDesk.id]: messages },
	}),
];

/** Growth Desk's reply in progress, having opened a page in its browser. */
const browsing: Message = {
	...said("90", "bot", "", "2026-09-18T06:20:00.000Z"),
	status: "writing",
	parts: [
		{
			type: "tool_call",
			id: "0199a3a0-0000-7000-8000-000000000591",
			tool: "browser_navigate",
			input: { url: "https://example.com/pricing" },
			output: null,
			status: "running",
			error: null,
			approval: null,
			atOffset: 0,
			startedAt: "2026-09-18T06:20:01.000Z",
			finishedAt: null,
		},
	],
};

/** The bot's computer, a card in its Details from a tablet up, which opens its desktop. */
export const Computer = meta.story({
	beforeEach({ msw }) {
		msw.use(...computerHandlers(saidInChat));
	},
	play: async ({ canvas }) => {
		const details = await openDetails(canvas);
		await waitFor(() =>
			expect(within(details).getByRole("button", { name: "Not running" })).toBeVisible(),
		);
	},
});

/**
 * Without computers set up in the workspace, its card is still in Details,
 * and opens to say what computers are for and how to get them.
 */
export const NoComputer = meta.story({
	play: async ({ canvas }) => {
		const details = await openDetails(canvas);
		await userEvent.click(await within(details).findByRole("button", { name: "No computer" }));
		const computer = await canvas.findByRole("region", { name: `${growthDesk.name}'s computer` });
		await expect(await within(computer).findByText("Computers aren't set up yet")).toBeVisible();
		await expect(within(computer).getByText("No computer")).toBeVisible();
		await expect(within(computer).getByRole("link", { name: "Set up computers" })).toHaveAttribute(
			"href",
			expect.stringMatching(/[?&]settings=computers$/),
		);
	},
});

/**
 * While the bot is browsing, its screen shows live in the reply. Opening the screen shows the desktop beside the chat, watched
 * until the member takes over.
 */
export const ComputerInUse = meta.story({
	beforeEach({ msw }) {
		msw.use(...computerHandlers([...saidInChat, browsing]));
	},
	play: async ({ canvas }) => {
		const screen = await canvas.findByRole("article", { name: `${growthDesk.name}'s screen` });
		await userEvent.click(
			within(screen).getByRole("button", { name: `Open ${growthDesk.name}'s desktop` }),
		);
		const desktop = await canvas.findByRole("region", { name: `${growthDesk.name}'s computer` });
		await expect(within(desktop).getByText("has control")).toBeVisible();
		await userEvent.click(within(desktop).getByRole("button", { name: "Take over" }));
		await expect(within(desktop).getByRole("button", { name: "Hand back" })).toBeVisible();
		// Only the desktop beside the chat is connected while it is open.
		await expect(canvas.queryByRole("article", { name: `${growthDesk.name}'s screen` })).toBeNull();
	},
});

/** A member who can't resolve a chat reaches the active computer directly from the phone header. */
export const ComputerInUseOnAPhone = meta.story({
	globals: { viewport: { value: "iphone12", isRotated: false } },
	beforeEach({ msw }) {
		msw.use(
			...computerHandlers([...saidInChat, browsing], {
				...growthDesk.permissions,
				resources: { ...growthDesk.permissions.resources, resolveChats: false },
			}),
		);
	},
	play: async ({ canvas }) => {
		const computer = await canvas.findByRole("button", {
			name: `${growthDesk.name} is using the computer. Open its desktop`,
		});
		await userEvent.click(computer);
		await expect(
			await screen.findByRole("button", { name: `Open ${growthDesk.name}'s computer full screen` }),
		).toBeVisible();
	},
});

const pricing: ListedWrittenFile = {
	id: "0199a3a0-0000-7000-8000-0000000005f1",
	chatId: storyChatFor(growthDesk).id,
	kind: "markdown",
	title: "Competitor pricing",
	version: 1,
	createdBy: { botId: growthDesk.id, name: growthDesk.name },
	createdAt: "2026-09-18T06:08:00.000Z",
	updatedAt: "2026-09-18T06:08:00.000Z",
};

const pricingContent = `# Competitor pricing

| Company | Monthly | Annual |
| --- | --- | --- |
| Ledgerly | $29 | $290 |
| Tallyhq | $35 | $336 |
| Northpass | $24 | $240 |
`;

/** Growth Desk's reply that made the pricing document. */
const madePricing: Message = {
	...said("95", "bot", "Here's the pricing, monthly and annual.", "2026-09-18T06:08:00.000Z"),
	parts: [
		{
			type: "tool_call",
			id: "0199a3a0-0000-7000-8000-000000000596",
			tool: "file_write",
			input: {},
			output: {
				status: "written",
				fileId: pricing.id,
				kind: pricing.kind,
				title: pricing.title,
				version: pricing.version,
			},
			status: "completed",
			error: null,
			approval: null,
			atOffset: 0,
			startedAt: "2026-09-18T06:07:30.000Z",
			finishedAt: "2026-09-18T06:08:00.000Z",
		},
		{ type: "text", text: "Here's the pricing, monthly and annual." },
	],
};

const fileHandlers = ({
	liveEditor = refuseLiveEditor(pricing.id),
	contentSent = Promise.resolve(),
}: {
	liveEditor?: WebSocketHandler;
	/** Until it settles, the file's current version is on its way. */
	contentSent?: Promise<void>;
} = {}) => {
	const files = `${API}/files/:fileId`;
	const shown = {
		...pricing,
		content: pricingContent,
		shownVersion: { number: 1, author: pricing.createdBy, createdAt: pricing.createdAt },
	};
	return [
		...appHandlers({ messages: { [growthDesk.id]: [...saidInChat, madePricing] } }),
		liveEditor,
		// The bot's files, which the file opened must be among to be shown as the bot's.
		http.get(`${API}/projects/:projectId/files`, ({ params }) =>
			HttpResponse.json(params.projectId === growthDesk.defaultProjectId ? [pricing] : []),
		),
		http.get(files, async () => {
			await contentSent;
			return HttpResponse.json(shown);
		}),
		http.get(`${files}/versions/:version`, () => HttpResponse.json(shown)),
		http.get(`${files}/versions`, () => HttpResponse.json([shown.shownVersion])),
	];
};

/**
 * A file the bot made, as a card in its reply. Opening it shows it large
 * beside the chat, and Close puts it away. While it is open, its card in the
 * chat is only its line, without the preview, and there is no Details, whose
 * place it has taken. As the editor can't be joined here, the file is read
 * instead.
 */
export const OpenFile = meta.story({
	beforeEach({ msw }) {
		msw.use(...fileHandlers());
	},
	play: async ({ canvas }) => {
		const card = await canvas.findByRole("article", { name: pricing.title });
		await userEvent.click(
			within(card).getAllByRole("button", { name: `Open ${pricing.title}` })[0] as HTMLElement,
		);
		const annual = await canvas.findByRole("columnheader", { name: "Annual" });
		const stage = canvas.getByRole("region", { name: pricing.title });
		await expect(stage).toContainElement(annual);
		await expect(annual).toBeVisible();
		await expect(canvas.queryByRole("complementary", { name: "File chat" })).toBeNull();
		const log = canvas.getByRole("log", { name: "Chat messages" });
		await expect(log).toBeVisible();
		const line = within(log).getByRole("article", { name: pricing.title });
		await expect(within(line).queryByRole("columnheader", { name: "Annual" })).toBeNull();
		// The chat's messages rise into view again as it comes back.
		const open = within(line).getByRole("button", { name: `Open ${pricing.title}` });
		await waitFor(() => expect(open).toBeVisible());
		await expect(canvas.queryByRole("button", { name: "Details" })).toBeNull();
		await userEvent.click(within(stage).getByRole("button", { name: "Close" }));
		await expect(await canvas.findByRole("button", { name: "Details" })).toBeVisible();
		await expect(canvas.queryByRole("region", { name: pricing.title })).toBeNull();
	},
});

let sendContent = () => {};
let refuseEditor = () => {};

/** What was last sent in the chat as a message, as the API received it. */
let sentBesideFile: string | undefined;

/**
 * A file the member may change opens beside this chat, which stays as it is
 * while the editor joins: what is typed in it is a message in this chat. When
 * the editor can't be joined, the file is read beside the chat instead.
 */
export const FileWhileItsEditorJoins = meta.story({
	globals: { viewport: { value: "desktop" } },
	beforeEach({ msw }) {
		const contentSent = Promise.withResolvers<void>();
		const refused = Promise.withResolvers<void>();
		sendContent = contentSent.resolve;
		refuseEditor = refused.resolve;
		sentBesideFile = undefined;
		msw.use(
			http.post(`${API}/chats/:chatId/messages`, async ({ request }) => {
				sentBesideFile = ((await request.json()) as { message: string }).message;
				const message = said("62", "you", sentBesideFile, "2026-09-18T06:10:00.000Z");
				return HttpResponse.json(message, { status: 201 });
			}),
			...fileHandlers({
				liveEditor: holdLiveEditor(pricing.id, refused.promise),
				contentSent: contentSent.promise,
			}),
		);
	},
	play: async ({ canvas }) => {
		const card = await canvas.findByRole("article", { name: pricing.title });
		await userEvent.click(
			within(card).getAllByRole("button", { name: `Open ${pricing.title}` })[0] as HTMLElement,
		);
		const chat = canvas.getByRole("log", { name: "Chat messages" });
		await expect(chat).toBeVisible();
		await expect(canvas.getByText("Loading file")).toBeInTheDocument();
		await expect(canvas.queryByRole("complementary", { name: "File chat" })).toBeNull();

		sendContent();
		await expect(await canvas.findByText("Opening editor")).toBeInTheDocument();
		await expect(chat).toBeVisible();
		const composer = canvas.getByRole("textbox", { name: `Message ${growthDesk.name}` });
		await userEvent.type(composer, "Add a column for discounts");
		await userEvent.click(canvas.getByRole("button", { name: "Send message" }));
		await waitFor(() => expect(sentBesideFile).toBe("Add a column for discounts"));

		refuseEditor();
		await expect(await canvas.findByRole("columnheader", { name: "Annual" })).toBeVisible();
		await expect(chat).toBeVisible();
	},
});

/** On a phone the opened file covers the chat. */
export const FileOnAPhone = meta.story({
	globals: { viewport: { value: "iphone12", isRotated: false } },
	beforeEach({ msw }) {
		msw.use(...fileHandlers());
	},
	render: () => <StoryApp path={`${chatPath(growthDesk)}?file=${pricing.id}`} />,
	play: async ({ canvas }) => {
		const annual = await canvas.findByRole("columnheader", { name: "Annual" });
		await expect(canvas.getByRole("region", { name: pricing.title })).toContainElement(annual);
		await expect(annual).toBeVisible();
	},
});

const uploadedFileId = "0199a3a0-0000-7000-8000-000000000a51";
/** What the last message sent asked for, as the API received it. */
let lastSent: { message: string; attachments?: string[] } | undefined;

const attachmentHandlers = [
	http.post(`${API}/projects/:projectId/uploads`, ({ request }) => {
		const query = new URL(request.url).searchParams;
		return HttpResponse.json(
			{
				id: uploadedFileId,
				name: query.get("name"),
				contentType: query.get("type") ?? "application/octet-stream",
				size: 4,
			},
			{ status: 201 },
		);
	}),
	http.post(`${API}/chats/:chatId/messages`, async ({ request }) => {
		lastSent = (await request.json()) as typeof lastSent;
		return HttpResponse.json(
			said("61", "you", lastSent?.message ?? "", "2026-09-18T06:10:00.000Z"),
			{
				status: 201,
			},
		);
	}),
	...appHandlers({ messages: { [growthDesk.id]: saidInChat } }),
];

/**
 * A file chosen with the paperclip uploads straight away. Once it has, a message with
 * no text can carry it, and sending clears it from the composer.
 */
export const AttachAndSend = meta.story({
	beforeEach({ msw }) {
		lastSent = undefined;
		msw.use(...attachmentHandlers);
	},
	play: async ({ canvas, canvasElement }) => {
		await canvas.findByRole("textbox", { name: `Message ${growthDesk.name}` });
		const picker = canvasElement.querySelector<HTMLInputElement>('input[type="file"]');
		if (!picker) throw new Error("The composer has no file picker");
		await userEvent.upload(
			picker,
			new File(["%PDF"], "acme-retail-request.pdf", { type: "application/pdf" }),
		);
		const files = canvas.getByRole("list", { name: "Attached files" });
		await expect(
			within(files).getByRole("button", { name: "Remove acme-retail-request.pdf" }),
		).toBeInTheDocument();
		const send = canvas.getByRole("button", { name: "Send message" });
		await waitFor(() => expect(send).toBeEnabled());
		await userEvent.click(send);
		await waitFor(() => expect(lastSent?.attachments).toEqual([uploadedFileId]));
		await expect(lastSent?.message).toBe("");
		await expect(canvas.queryByRole("list", { name: "Attached files" })).not.toBeInTheDocument();
	},
});

/**
 * The API refuses a message when a file it carries is gone, such as one
 * cleared for waiting too long. Its files come back failed, saying why, and
 * Retry uploads each again from the computer.
 */
export const SendRefusedFileGone = meta.story({
	beforeEach({ msw }) {
		msw.use(
			http.post(`${API}/chats/:chatId/messages`, () =>
				HttpResponse.json(
					{
						_tag: "BadRequest",
						message: "A file to send is no longer there. Remove it and attach it again",
						error: {
							_tag: "UnsentAttachmentsNotFound",
							userMessage: "A file to send is no longer there. Remove it and attach it again",
							isRetryable: false,
						},
					},
					{ status: 400 },
				),
			),
			...attachmentHandlers,
		);
	},
	play: async ({ canvas, canvasElement }) => {
		await canvas.findByRole("textbox", { name: `Message ${growthDesk.name}` });
		const picker = canvasElement.querySelector<HTMLInputElement>('input[type="file"]');
		if (!picker) throw new Error("The composer has no file picker");
		await userEvent.upload(
			picker,
			new File(["%PDF"], "acme-retail-request.pdf", { type: "application/pdf" }),
		);
		const send = canvas.getByRole("button", { name: "Send message" });
		await waitFor(() => expect(send).toBeEnabled());
		await userEvent.click(send);

		const retry = await canvas.findByRole("button", { name: "Retry acme-retail-request.pdf" });
		await expect(retry).toHaveAccessibleDescription(
			/It was no longer there when the message was sent/,
		);
		await expect(
			canvas.getByText(/It was no longer there when the message was sent/),
		).toBeVisible();
		// Send went with the files it sent and is back with them, so it is found again.
		const sendAgain = canvas.getByRole("button", { name: "Send message" });
		await expect(sendAgain).toBeDisabled();

		await userEvent.click(retry);
		await waitFor(() => expect(sendAgain).toBeEnabled());
	},
});

/** Files dragged anywhere over the chat below its header can be dropped to attach them. */
export const DraggingFiles = meta.story({
	play: async ({ canvas }) => {
		const log = await canvas.findByRole("log", { name: "Chat messages" });
		const dataTransfer = new DataTransfer();
		dataTransfer.items.add(new File(["%PDF"], "acme-retail-request.pdf"));
		log.dispatchEvent(
			new DragEvent("dragenter", { bubbles: true, cancelable: true, dataTransfer }),
		);
		await expect(await canvas.findByText("Drop files to attach")).toBeVisible();
	},
});
