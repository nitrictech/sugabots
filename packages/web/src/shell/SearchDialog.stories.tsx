import { listedChat } from "@sugabots/contracts/testing";
import type { WorkspaceSearchResults } from "@sugabots/contracts/workspace-search";
import { delay, HttpResponse, http } from "msw";
// The dialog is portalled to the body, so reaching it means `screen`.
import { expect, screen, waitFor, within } from "storybook/test";
import preview from "#storybook/preview";
import { IS_MAC } from "@/lib/platform.ts";
import {
	chief,
	engineering,
	growthDesk,
	linearHandler,
	storyBots,
	tripPlanner,
} from "@/shell/story-fixtures.test-support.ts";
import {
	appHandlers,
	chatPath,
	StoryApp,
	storyChatDetails,
	storyChatFor,
	storyMember,
	storyMessage,
	storyProjectChatFor,
	storyWorkspace,
} from "@/story-app.test-support.tsx";

/*
 * Search opens from the sidebar or with ⌘K. The workspace's projects and bots
 * appear above matching chats, messages, automations and files. Members can
 * ask a personal bot below the results.
 */

const API = import.meta.env.VITE_API_URL as string;
const APPROVALS = `/${storyWorkspace.slug}/approvals`;
const HOME = `/${storyWorkspace.slug}/home`;
const SHORTCUT = IS_MAC ? "{Meta>}k{/Meta}" : "{Control>}k{/Control}";
const QUESTION = "What did we decide about pricing?";
/** A question longer than a search looks for. */
const LONG_QUESTION = `Summarize this for me: ${"The pricing page needs a new plan. ".repeat(6)}`;
const ASK = new RegExp(`^Ask ${chief.name}`);
/** Where this browser keeps the chats the story's member opened last in its workspace. */
const RECENT_CHATS_KEY = `sugabots-recent-chats:${storyMember.id}:${storyWorkspace.id}`;

const engineeringChat = storyProjectChatFor(engineering);
const growthChat = storyChatFor(growthDesk);

/** What a search for "launch" finds. */
const LAUNCH: WorkspaceSearchResults = {
	chats: [
		{
			id: growthChat.id,
			projectId: growthDesk.defaultProjectId,
			title: "Launch plan for Q1",
			resolvedAt: null,
		},
		{
			id: engineeringChat.id,
			projectId: engineering.id,
			title: "Launch checklist",
			resolvedAt: "2026-09-12T09:00:00.000Z",
		},
	],
	messages: [
		{
			kind: "chat",
			projectId: engineering.id,
			chatId: engineeringChat.id,
			chatTitle: "Launch checklist",
			matches: [
				{
					id: "0199a3a0-0000-7000-8000-0000000005e1",
					author: storyMember.name,
					at: "2026-09-17T10:00:00.000Z",
					excerpt: "…we could move the launch to Thursday…",
				},
				{
					id: "0199a3a0-0000-7000-8000-0000000005e3",
					author: chief.name,
					at: "2026-09-16T15:00:00.000Z",
					excerpt: "…the launch notes are in the doc now…",
				},
				{
					id: "0199a3a0-0000-7000-8000-0000000005e4",
					author: storyMember.name,
					at: "2026-09-12T09:00:00.000Z",
					excerpt: "Launch review moved to Friday",
				},
				{
					id: "0199a3a0-0000-7000-8000-0000000005e5",
					author: chief.name,
					at: "2026-09-10T11:00:00.000Z",
					excerpt: "…the launch date is still open…",
				},
				{
					id: "0199a3a0-0000-7000-8000-0000000005e6",
					author: storyMember.name,
					at: "2026-09-08T16:00:00.000Z",
					excerpt: "Launch prep starts Monday",
				},
			],
			matchCount: 12,
			moreMatches: false,
		},
		{
			kind: "run",
			id: "0199a3a0-0000-7000-8000-0000000005e2",
			projectId: growthDesk.defaultProjectId,
			chatId: "0199a3a0-0000-7000-8000-0000000005f1",
			automationId: "0199a3a0-0000-7000-8000-0000000005a1",
			automationName: "Weekly launch digest",
			runChatId: "0199a3a0-0000-7000-8000-0000000005f2",
			author: "Weekly launch digest",
			at: "2026-09-14T08:00:00.000Z",
			excerpt: "**Launch readiness:** 4 of 6 tasks done",
			earlierRuns: 12,
			moreEarlierRuns: false,
		},
	],
	automations: [
		{
			id: "0199a3a0-0000-7000-8000-0000000005a1",
			projectId: growthDesk.defaultProjectId,
			name: "Weekly launch digest",
		},
	],
	files: [
		{
			id: "0199a3a0-0000-7000-8000-0000000005c1",
			projectId: engineering.id,
			kind: "markdown",
			name: "Launch plan.md",
		},
		{
			id: "0199a3a0-0000-7000-8000-0000000005c2",
			projectId: engineering.id,
			kind: "upload",
			name: "launch-deck.pdf",
		},
	],
};

const NOTHING: WorkspaceSearchResults = { chats: [], messages: [], automations: [], files: [] };

/** The chat each "Ask" starts: a new one, apart from every chat the app has. */
const ASKED_CHAT = {
	...storyChatFor(chief),
	id: "0199a3a0-0000-7000-8000-0000000005d1",
	title: QUESTION,
};

/** The first message an "Ask" started a chat with, and the project it went to. */
let asked: { projectId: string; message: string } | undefined;

const meta = preview.meta({
	title: "Views/Search",
	tags: ["ai-generated"],
	parameters: { layout: "fullscreen" },
	beforeEach({ msw }) {
		asked = undefined;
		// Each story starts with no chat opened before, as opening one keeps it for search.
		localStorage.removeItem(RECENT_CHATS_KEY);
		msw.use(
			http.post(`${API}/workspaces/:workspace/search`, async ({ request }) => {
				const { query } = (await request.json()) as { query: string };
				return HttpResponse.json(query.toLowerCase().includes("launch") ? LAUNCH : NOTHING);
			}),
			http.post(`${API}/projects/:projectId/chats`, async ({ request, params }) => {
				const { message } = (await request.json()) as { message: string };
				asked = { projectId: String(params.projectId), message };
				return HttpResponse.json(
					{
						chat: ASKED_CHAT,
						message: storyMessage({
							id: "a1",
							chatId: ASKED_CHAT.id,
							by: "you",
							text: message,
							at: "2026-09-18T07:00:00.000Z",
						}),
					},
					{ status: 201 },
				);
			}),
			http.get(`${API}/chats/${ASKED_CHAT.id}`, () => {
				const details = storyChatDetails(chief);
				return HttpResponse.json({
					...details,
					chat: { ...details.chat, id: ASKED_CHAT.id, rootChatId: ASKED_CHAT.id, title: QUESTION },
				});
			}),
			...appHandlers(),
		);
		return () => localStorage.removeItem(RECENT_CHATS_KEY);
	},
});

/** The search dialog, once it has finished fading in. */
async function openedDialog() {
	const dialog = await screen.findByRole("dialog", { name: "Search" });
	await waitFor(() => expect(dialog).toBeVisible());
	return dialog;
}

/** Opens search with the sidebar's Search, and finds its box. */
async function openFromTheSidebar(
	canvas: ReturnType<typeof within>,
	userEvent: { click: (element: Element) => Promise<void> },
) {
	await userEvent.click(await canvas.findByRole("button", { name: "Search" }));
	const dialog = await openedDialog();
	return { dialog, box: within(dialog).getByRole("combobox", { name: "Search" }) };
}

/** Each kind it finds is a group, the best first, and Enter opens the first result. */
export const Find = meta.story({
	render: () => <StoryApp path={APPROVALS} />,
	play: async ({ canvas, userEvent }) => {
		const { dialog, box } = await openFromTheSidebar(canvas, userEvent);
		await expect(box).toHaveFocus();
		await userEvent.type(box, "launch");
		const first = await within(dialog).findByRole("option", { name: /^Launch plan for Q1/ });
		for (const kind of ["Chats", "Messages", "Automations", "Files"]) {
			await expect(within(dialog).getByText(kind)).toBeVisible();
		}
		await expect(within(dialog).getByRole("option", { name: /^launch-deck\.pdf/ })).toBeVisible();
		await waitFor(() => expect(first).toHaveAttribute("data-highlighted"));
		await userEvent.keyboard("{Enter}");
		await waitFor(() => expect(screen.queryByRole("dialog", { name: "Search" })).toBeNull());
		await expect(
			await canvas.findByRole("textbox", { name: `Message ${growthDesk.name}` }),
		).toBeVisible();
	},
});

/** An exact handle takes the first spot above a matching project and chats. */
export const ProjectsAndBots = meta.story({
	render: () => <StoryApp path={HOME} />,
	beforeEach({ msw }) {
		msw.use(
			http.post(`${API}/workspaces/:workspace/search`, async ({ request }) => {
				const { query } = (await request.json()) as { query: string };
				const chats = LAUNCH.chats.filter((chat) =>
					chat.title.toLowerCase().includes(query.toLowerCase()),
				);
				return HttpResponse.json({ ...NOTHING, chats });
			}),
			...appHandlers({
				projects: [{ ...engineering, name: "Launch team" }],
				bots: [
					chief,
					growthDesk,
					{ ...linearHandler, name: "Release coordinator", handle: "launch", address: "launch" },
					{
						...tripPlanner,
						name: "Launch calendar",
						permissions: { ...tripPlanner.permissions, talk: false },
					},
				],
			}),
		);
	},
	play: async ({ canvas, userEvent }) => {
		const { dialog, box } = await openFromTheSidebar(canvas, userEvent);
		await userEvent.type(box, "launch");
		await within(dialog).findByRole("option", { name: /^Launch plan for Q1/ });
		const options = within(dialog).getAllByRole("option");
		await expect(options[0]).toHaveAccessibleName("Release coordinator @launch");
		await expect(options[0]).toHaveAttribute("data-highlighted");
		await expect(options[1]).toHaveAccessibleName("Launch team /engineering");
		await expect(within(dialog).queryByText("Launch calendar")).toBeNull();
		await expect(options.at(-1)).toHaveAccessibleName(ASK);
	},
});

/** A member who knows the task can find a bot by its description without sending a message. */
export const FindByDescription = meta.story({
	render: () => <StoryApp path={APPROVALS} />,
	beforeEach({ msw }) {
		msw.use(
			...appHandlers({
				bots: [chief, { ...growthDesk, description: "Checks renewals and drafts quotes." }],
			}),
		);
	},
	play: async ({ canvas, userEvent }) => {
		const { dialog, box } = await openFromTheSidebar(canvas, userEvent);
		await userEvent.type(box, "renewals");
		const bot = await within(dialog).findByRole("option", { name: /^Growth Desk/ });
		await expect(bot).toHaveTextContent("Checks renewals and drafts quotes.");
		await waitFor(() => expect(bot).toHaveAttribute("data-highlighted"));
		await userEvent.keyboard("{Enter}");
		await expect(await canvas.findByRole("textbox", { name: "Message Growth Desk" })).toBeVisible();
		await expect(asked).toBeUndefined();
	},
});

/** Finding a public project by its address opens its Join page without joining. */
export const ProjectToJoin = meta.story({
	render: () => <StoryApp path={HOME} />,
	beforeEach({ msw }) {
		msw.use(
			...appHandlers({
				projects: [
					{
						...engineering,
						name: "Platform",
						isMember: false,
						leadBotId: null,
						permissions: { ...engineering.permissions, join: true },
					},
				],
			}),
		);
	},
	play: async ({ canvas, userEvent }) => {
		const { dialog, box } = await openFromTheSidebar(canvas, userEvent);
		await userEvent.type(box, engineering.slug);
		const project = await within(dialog).findByRole("option", { name: /^Platform.*To join/ });
		await waitFor(() =>
			expect(within(dialog).getByRole("listbox")).toHaveAttribute("aria-busy", "false"),
		);
		await expect(within(dialog).queryByText("Nothing matches")).toBeNull();
		await userEvent.click(project);
		await expect(await canvas.findByRole("button", { name: "Join Platform" })).toBeVisible();
	},
});

/** Enter opens a bot by @handle even before the first chat, without sending the search text. */
export const OpenBotByHandle = meta.story({
	render: () => <StoryApp path={HOME} />,
	beforeEach({ msw }) {
		msw.use(
			http.get(`${API}/workspaces/:workspace/bots`, () =>
				HttpResponse.json([
					chief,
					{ ...tripPlanner, name: "Growth Desk" },
					{ ...growthDesk, name: "Marketing", pinned: false, defaultProjectId: null },
				]),
			),
			http.put(`${API}/bots/${growthDesk.id}/personal-project`, () =>
				HttpResponse.json({ projectId: growthDesk.defaultProjectId }),
			),
		);
	},
	play: async ({ canvas, userEvent }) => {
		const { box } = await openFromTheSidebar(canvas, userEvent);
		await userEvent.type(box, "@growth-desk{Enter}");
		await expect(
			await canvas.findByRole("navigation", { name: "Marketing's pages" }),
		).toBeVisible();
		await expect(asked).toBeUndefined();
	},
});

/**
 * Without a matching project or bot, Enter waits for the answer, whatever an
 * earlier search left highlighted.
 */
export const EnterBeforeItAnswers = meta.story({
	render: () => <StoryApp path={APPROVALS} />,
	beforeEach({ msw }) {
		msw.use(
			http.post(`${API}/workspaces/:workspace/search`, async ({ request }) => {
				const { query } = (await request.json()) as { query: string };
				if (!query.includes("launch")) return HttpResponse.json(NOTHING);
				await delay(400);
				return HttpResponse.json(LAUNCH);
			}),
		);
	},
	play: async ({ canvas, userEvent }) => {
		const { dialog, box } = await openFromTheSidebar(canvas, userEvent);
		await userEvent.type(box, "pricing");
		await waitFor(() =>
			expect(within(dialog).getByRole("status")).toHaveTextContent("Nothing matches"),
		);
		await expect(within(dialog).getByRole("option", { name: ASK })).toHaveAttribute(
			"data-highlighted",
		);
		await userEvent.type(box, " launch{Enter}");
		const first = await within(dialog).findByRole("option", { name: /^Launch plan for Q1/ });
		await waitFor(() => expect(first).toHaveAttribute("data-highlighted"));
		await expect(asked).toBeUndefined();
		await expect(dialog).toBeVisible();
	},
});

/** Answers the search a story holds, when the story chooses. */
let answerHeldSearch: (() => void) | undefined;

/**
 * While a project matches immediately, the previous chat stays under the pointer
 * until the search answers. A click there must neither open it nor ask a bot.
 */
export const ClickBeforeItAnswers = meta.story({
	render: () => <StoryApp path={APPROVALS} />,
	beforeEach({ msw }) {
		answerHeldSearch = undefined;
		msw.use(
			...appHandlers({ projects: [{ ...engineering, name: "Launch pricing" }] }),
			http.post(`${API}/workspaces/:workspace/search`, async ({ request }) => {
				const { query } = (await request.json()) as { query: string };
				if (!query.includes("pricing")) return HttpResponse.json(LAUNCH);
				await new Promise<void>((resolve) => {
					answerHeldSearch = resolve;
				});
				return HttpResponse.json(NOTHING);
			}),
		);
		return () => answerHeldSearch?.();
	},
	play: async ({ canvas, userEvent }) => {
		const { dialog, box } = await openFromTheSidebar(canvas, userEvent);
		await userEvent.type(box, "launch");
		const earlier = await within(dialog).findByRole("option", { name: /^Launch plan for Q1/ });
		await userEvent.type(box, " pricing");
		await waitFor(() => expect(answerHeldSearch).toBeDefined());

		const project = within(dialog).getByRole("option", { name: /^Launch pricing/ });
		await userEvent.keyboard("{ArrowUp}");
		await expect(project).toHaveAttribute("data-highlighted");
		await expect(earlier).toBeVisible();
		await userEvent.click(earlier);

		await expect(dialog).toBeVisible();
		answerHeldSearch?.();
		await waitFor(() => expect(earlier).not.toBeInTheDocument());
		await expect(project).toHaveAttribute("data-highlighted");
		await expect(asked).toBeUndefined();
		await expect(
			canvas.queryByRole("textbox", { name: `Message ${growthDesk.name}` }),
		).not.toBeInTheDocument();
	},
});

/**
 * Arrow keys pressed before the search has answered leave the highlight on the
 * first row, so the answer's best match is what Enter opens. Home and End
 * still move the caret.
 */
export const ArrowsWaitForTheSearch = meta.story({
	render: () => <StoryApp path={APPROVALS} />,
	beforeEach({ msw }) {
		msw.use(
			http.post(`${API}/workspaces/:workspace/search`, async ({ request }) => {
				const { query } = (await request.json()) as { query: string };
				if (query.includes("plan")) await delay(400);
				return HttpResponse.json(LAUNCH);
			}),
		);
	},
	play: async ({ canvas, userEvent }) => {
		const { dialog, box } = await openFromTheSidebar(canvas, userEvent);
		await userEvent.type(box, "launch");
		const first = await within(dialog).findByRole("option", { name: /^Launch plan for Q1/ });
		await waitFor(() => expect(first).toHaveAttribute("data-highlighted"));
		await userEvent.type(box, " plan{ArrowDown}{ArrowDown}{Home}");
		// In the box, Home and End still move the caret, and only the caret.
		await expect(box).toHaveProperty("selectionStart", 0);
		await expect(first).toHaveAttribute("data-highlighted");
		await userEvent.keyboard("{End}");
		await expect(box).toHaveProperty("selectionStart", "launch plan".length);
		await expect(first).toHaveAttribute("data-highlighted");
		const list = within(dialog).getByRole("listbox");
		await waitFor(() => expect(list).toHaveAttribute("aria-busy", "true"));
		await waitFor(() => expect(list).toHaveAttribute("aria-busy", "false"));
		await expect(first).toHaveAttribute("data-highlighted");
	},
});

/** Pending history must neither pick a shortcut for Enter nor change one chosen with the arrows. */
export const ChoosingWhileRecentChatsLoad = meta.story({
	loaders: [() => ({ history: Promise.withResolvers<void>() })],
	beforeEach({ msw, loaded }) {
		localStorage.setItem(
			RECENT_CHATS_KEY,
			JSON.stringify([{ chatId: growthChat.id, projectId: growthChat.projectId }]),
		);
		msw.use(
			http.get(`${API}/projects/${growthChat.projectId}/chats`, async () => {
				await loaded.history.promise;
				return HttpResponse.json({ chats: [listedChat(growthChat)], automations: [], runs: [] });
			}),
		);
		return () => localStorage.removeItem(RECENT_CHATS_KEY);
	},
	render: () => <StoryApp path={APPROVALS} />,
	play: async ({ canvas, userEvent, loaded }) => {
		const { dialog } = await openFromTheSidebar(canvas, userEvent);
		const project = within(dialog).getByRole("option", { name: /^New project/ });
		try {
			await userEvent.keyboard("{Enter}");
			await expect(dialog).toBeVisible();
			await userEvent.keyboard("{ArrowDown}{ArrowDown}");
			await waitFor(() => expect(project).toHaveAttribute("data-highlighted"));
		} finally {
			loaded.history.resolve();
		}
		await within(dialog).findByRole("option", { name: new RegExp(`^${growthChat.title}`) });
		await expect(project).toHaveAttribute("data-highlighted");
		await userEvent.keyboard("{Enter}");
		const create = await screen.findByRole("dialog", { name: "New project" });
		await waitFor(() => expect(create).toBeVisible());
	},
});

/**
 * Before anything is typed, search offers the chats the member opened last,
 * leaving out the one open, and Enter goes back to the latest.
 */
export const RecentChats = meta.story({
	render: () => <StoryApp path={chatPath(growthDesk)} />,
	play: async ({ canvas, userEvent }) => {
		const composer = await canvas.findByRole("textbox", { name: `Message ${growthDesk.name}` });
		await userEvent.keyboard(SHORTCUT);
		const dialog = await openedDialog();
		await expect(within(dialog).queryByText("Recent chats")).toBeNull();
		// Leaves the chat for one of its bot's automations.
		await userEvent.type(within(dialog).getByRole("combobox", { name: "Search" }), "launch");
		await userEvent.click(
			await within(dialog).findByRole("option", {
				name: new RegExp(`^Weekly launch digest.*${growthDesk.name}`),
			}),
		);
		await waitFor(() => expect(composer).not.toBeInTheDocument());
		await userEvent.keyboard(SHORTCUT);
		const again = await openedDialog();
		await expect(within(again).getByText("Recent chats")).toBeVisible();
		const recent = within(again).getByRole("option", { name: new RegExp(`^${growthChat.title}`) });
		await waitFor(() => expect(recent).toHaveAttribute("data-highlighted"));
		await userEvent.keyboard("{Enter}");
		await expect(
			await canvas.findByRole("textbox", { name: `Message ${growthDesk.name}` }),
		).toBeVisible();
	},
});

/**
 * Before anything is typed, search offers what the member may start: New bot
 * opens its own dialog once search has closed.
 */
export const StartABot = meta.story({
	render: () => <StoryApp path={APPROVALS} />,
	play: async ({ canvas, userEvent }) => {
		const { dialog } = await openFromTheSidebar(canvas, userEvent);
		await expect(
			within(dialog).getByRole("option", { name: new RegExp(`^New automation.*${chief.name}`) }),
		).toBeVisible();
		await expect(within(dialog).getByRole("option", { name: /^New project/ })).toBeVisible();
		await userEvent.click(within(dialog).getByRole("option", { name: /^New bot/ }));
		const newBot = await screen.findByRole("dialog", { name: "New bot" });
		await waitFor(() => expect(newBot).toBeVisible());
		await expect(screen.queryByRole("dialog", { name: "Search" })).toBeNull();
		// Search, gone, gives focus back to nothing, so New bot keeps it, and gives it back to Search.
		await expect(newBot.contains(document.activeElement)).toBe(true);
		await userEvent.keyboard("{Escape}");
		await waitFor(() => expect(screen.queryByRole("dialog", { name: "New bot" })).toBeNull());
		await waitFor(() => expect(canvas.getByRole("button", { name: "Search" })).toHaveFocus());
	},
});

/** A resolved chat is found too, and says so. */
export const ResolvedChat = meta.story({
	render: () => <StoryApp path={APPROVALS} />,
	play: async ({ canvas, userEvent }) => {
		const { dialog, box } = await openFromTheSidebar(canvas, userEvent);
		await userEvent.type(box, "launch");
		await expect(
			await within(dialog).findByRole("option", { name: /^Launch checklist.*Resolved/ }),
		).toBeVisible();
	},
});

/**
 * A chat's matching messages show under it, newest first: the first three,
 * then the rest in place when asked for, until something else is typed.
 */
export const AChatsMessages = meta.story({
	render: () => <StoryApp path={APPROVALS} />,
	play: async ({ canvas, userEvent }) => {
		const { dialog, box } = await openFromTheSidebar(canvas, userEvent);
		await userEvent.type(box, "launch");
		await expect(
			await within(dialog).findByRole("option", { name: /^Launch checklist.*12 messages match/ }),
		).toBeVisible();
		await expect(
			within(dialog).getByRole("option", { name: /move the launch to Thursday/ }),
		).toBeVisible();
		await expect(
			within(dialog).queryByRole("option", { name: /Launch prep starts Monday/ }),
		).toBeNull();

		await userEvent.click(within(dialog).getByRole("option", { name: "Show 2 more" }));
		await expect(
			within(dialog).getByRole("option", { name: /Launch prep starts Monday/ }),
		).toBeVisible();
		await expect(within(dialog).queryByRole("option", { name: "Show 2 more" })).toBeNull();
		await expect(box).toHaveValue("launch");

		await userEvent.type(box, " ");
		await expect(within(dialog).getByRole("option", { name: "Show 2 more" })).toBeVisible();
	},
});

/** Selecting a matching message opens its place in the chat, with newer messages still to read. */
export const OpeningAnOlderMatch = meta.story({
	render: () => <StoryApp path={APPROVALS} />,
	beforeEach({ msw }) {
		const match = storyMessage({
			id: "e1",
			chatId: engineeringChat.id,
			by: "you",
			text: "We could move the launch to Thursday.",
			at: "2026-09-17T10:00:00.000Z",
		});
		const latest = storyMessage({
			id: "f0",
			chatId: engineeringChat.id,
			by: chief,
			text: "The release is ready.",
			at: "2026-10-19T12:00:00.000Z",
		});
		msw.use(
			http.get(`${API}/chats/${engineeringChat.id}/messages`, ({ request }) => {
				const atMatch = new URL(request.url).searchParams.get("message") === match.id;
				return HttpResponse.json({
					items: [{ kind: "message", message: atMatch ? match : latest }],
					nextCursor: null,
					...(atMatch && { newerCursor: "after-the-launch-discussion" }),
				});
			}),
		);
	},
	play: async ({ canvas, userEvent }) => {
		await canvas.findByRole("main");
		await userEvent.keyboard(SHORTCUT);
		const dialog = await openedDialog();
		await userEvent.type(within(dialog).getByRole("combobox"), "launch");
		await userEvent.click(
			await within(dialog).findByRole("option", { name: /move the launch to Thursday/ }),
		);
		const row = (await canvas.findByText("We could move the launch to Thursday.")).closest(
			"[data-message-id]",
		);
		await waitFor(() => expect(row).toHaveFocus());
		await expect(canvas.getByRole("button", { name: "Load newer messages" })).toBeVisible();
		await expect(canvas.queryByText("The release is ready.")).toBeNull();
	},
});

/** An automation's runs show once, at the newest that matched, with how many earlier ones did. */
export const AnAutomationsRuns = meta.story({
	render: () => <StoryApp path={APPROVALS} />,
	play: async ({ canvas, userEvent }) => {
		const { dialog, box } = await openFromTheSidebar(canvas, userEvent);
		await userEvent.type(box, "launch");
		await expect(
			await within(dialog).findByRole("option", {
				name: /^Weekly launch digest.*12 earlier runs match.*Launch readiness: 4 of 6 tasks done/,
			}),
		).toBeVisible();
	},
});

/** Nothing matches a question, so Enter asks it of the member's personal bot, in a new chat. */
export const AskAPersonalBot = meta.story({
	render: () => <StoryApp path={APPROVALS} />,
	play: async ({ canvas, userEvent }) => {
		const { dialog, box } = await openFromTheSidebar(canvas, userEvent);
		await userEvent.type(box, QUESTION);
		await waitFor(() =>
			expect(within(dialog).getByRole("status")).toHaveTextContent("Nothing matches"),
		);
		const [ask, ...others] = within(dialog).getAllByRole("option");
		await expect(others).toEqual([]);
		await expect(ask).toHaveAccessibleName(ASK);
		await waitFor(() => expect(ask).toHaveAttribute("data-highlighted"));
		await userEvent.keyboard("{Enter}");
		await waitFor(() =>
			expect(asked).toEqual({ projectId: chief.defaultProjectId, message: QUESTION }),
		);
		await waitFor(() => expect(screen.queryByRole("dialog", { name: "Search" })).toBeNull());
		await expect(
			await canvas.findByRole("textbox", { name: `Message ${chief.name}` }),
		).toBeVisible();
	},
});

/** Too long to search, what is typed can still be asked of the member's personal bot. */
export const TooLongToSearch = meta.story({
	render: () => <StoryApp path={APPROVALS} />,
	play: async ({ canvas, userEvent }) => {
		const { dialog, box } = await openFromTheSidebar(canvas, userEvent);
		await userEvent.click(box);
		await userEvent.paste(LONG_QUESTION);
		await expect(within(dialog).getByText(/^Search looks for up to 200 characters/)).toBeVisible();
		const ask = within(dialog).getByRole("option", { name: ASK });
		await waitFor(() => expect(ask).toHaveAttribute("data-highlighted"));
		await userEvent.keyboard("{Enter}");
		await waitFor(() =>
			expect(asked).toEqual({ projectId: chief.defaultProjectId, message: LONG_QUESTION.trim() }),
		);
	},
});

/**
 * The member's personal bots are asked in the order they last chatted with
 * them, then oldest first, and Enter asks the one they chatted with last.
 */
export const AskTheBotChattedWithLast = meta.story({
	render: () => <StoryApp path={APPROVALS} />,
	beforeEach({ msw }) {
		msw.use(...appHandlers({ bots: [...storyBots, tripPlanner] }));
		localStorage.setItem(
			RECENT_CHATS_KEY,
			JSON.stringify([
				{
					chatId: storyChatFor(tripPlanner).id,
					projectId: tripPlanner.defaultProjectId,
					title: "Lisbon",
				},
			]),
		);
	},
	play: async ({ canvas, userEvent }) => {
		const { dialog, box } = await openFromTheSidebar(canvas, userEvent);
		await userEvent.type(box, QUESTION);
		await waitFor(() =>
			expect(within(dialog).getByRole("status")).toHaveTextContent("Nothing matches"),
		);
		const options = within(dialog).getAllByRole("option");
		await expect(options).toHaveLength(2);
		await waitFor(() => expect(options[0]).toHaveAttribute("data-highlighted"));
		await expect(options[0]).toHaveAccessibleName(`Ask ${tripPlanner.name} Enter to send`);
		await expect(options[1]).toHaveAccessibleName(`Ask ${chief.name}`);
		await userEvent.keyboard("{Enter}");
		await waitFor(() =>
			expect(asked).toEqual({ projectId: tripPlanner.defaultProjectId, message: QUESTION }),
		);
	},
});

/** Personal bots of one name are told apart by their handles. */
export const AskBotsThatShareAName = meta.story({
	render: () => <StoryApp path={APPROVALS} />,
	beforeEach({ msw }) {
		msw.use(...appHandlers({ bots: [...storyBots, { ...tripPlanner, name: chief.name }] }));
	},
	play: async ({ canvas, userEvent }) => {
		const { dialog, box } = await openFromTheSidebar(canvas, userEvent);
		await userEvent.type(box, QUESTION);
		await waitFor(() =>
			expect(within(dialog).getByRole("status")).toHaveTextContent("Nothing matches"),
		);
		await expect(within(dialog).getAllByRole("option")).toHaveLength(2);
		await expect(within(dialog).getByText(`@${chief.handle}`)).toBeVisible();
		await expect(within(dialog).getByText(`@${tripPlanner.handle}`)).toBeVisible();
	},
});

/** A search that runs past its time limit says so, and what to do. */
export const TooSlow = meta.story({
	render: () => <StoryApp path={APPROVALS} />,
	beforeEach({ msw }) {
		msw.use(
			http.post(`${API}/workspaces/:workspace/search`, () =>
				HttpResponse.json(
					{
						_tag: "ServiceUnavailable",
						message: "That search took too long. Try more specific words.",
					},
					{ status: 503 },
				),
			),
		);
	},
	play: async ({ canvas, userEvent }) => {
		const { dialog, box } = await openFromTheSidebar(canvas, userEvent);
		await userEvent.type(box, "the");
		await expect(await within(dialog).findByRole("alert")).toHaveTextContent(
			"That search took too long. Try more specific words.",
		);
		await expect(within(dialog).getByRole("listbox")).toHaveAttribute("aria-busy", "false");
	},
});

/** Whether the story holds the next search's answer until it calls `answerHeldSearch`. */
let holdNextSearch = false;

/**
 * After a search fails, Enter tries it again rather than ask a personal bot,
 * though asking is the only row left, and so does Try again, which
 * gives the box the focus back; moving to asking first asks.
 */
export const EnterAfterAFailure = meta.story({
	render: () => <StoryApp path={APPROVALS} />,
	beforeEach({ msw }) {
		holdNextSearch = false;
		answerHeldSearch = undefined;
		msw.use(
			http.post(`${API}/workspaces/:workspace/search`, async () => {
				if (holdNextSearch) {
					holdNextSearch = false;
					await new Promise<void>((resolve) => {
						answerHeldSearch = resolve;
					});
				}
				return HttpResponse.json(
					{
						_tag: "ServiceUnavailable",
						message: "That search took too long. Try more specific words.",
					},
					{ status: 503 },
				);
			}),
		);
		return () => answerHeldSearch?.();
	},
	play: async ({ canvas, userEvent }) => {
		const { dialog, box } = await openFromTheSidebar(canvas, userEvent);
		/** Waits for the search held to be asked, checks it is pending, and lets it fail again. */
		const failAgain = async () => {
			await waitFor(() => expect(answerHeldSearch).toBeDefined());
			await expect(within(dialog).queryByRole("alert")).toBeNull();
			answerHeldSearch?.();
			answerHeldSearch = undefined;
			await within(dialog).findByRole("alert");
		};
		await userEvent.type(box, "launch");
		await within(dialog).findByRole("alert");
		await expect(within(dialog).getByRole("option", { name: ASK })).toHaveAccessibleName(
			`Ask ${chief.name}`,
		);

		holdNextSearch = true;
		await userEvent.keyboard("{Enter}");
		await failAgain();
		await expect(asked).toBeUndefined();

		await userEvent.keyboard("{ArrowDown}");
		holdNextSearch = true;
		await userEvent.click(within(dialog).getByRole("button", { name: "Try again" }));
		await expect(box).toHaveFocus();
		await failAgain();
		await expect(within(dialog).getByRole("option", { name: ASK })).toHaveAccessibleName(
			`Ask ${chief.name}`,
		);

		await userEvent.keyboard("{ArrowDown}");
		await expect(within(dialog).getByRole("option", { name: ASK })).toHaveAccessibleName(
			`Ask ${chief.name} Enter to send`,
		);
		await userEvent.keyboard("{Enter}");
		await waitFor(() => expect(asked?.message).toBe("launch"));
	},
});

/** Escape closes it, and the focus goes back to Search. */
export const Escape = meta.story({
	render: () => <StoryApp path={APPROVALS} />,
	play: async ({ canvas, userEvent }) => {
		await openFromTheSidebar(canvas, userEvent);
		await userEvent.keyboard("{Escape}");
		await waitFor(() => expect(screen.queryByRole("dialog", { name: "Search" })).toBeNull());
		await expect(canvas.getByRole("button", { name: "Search" })).toHaveFocus();
	},
});

/** ⌘K, or Ctrl+K, opens it anywhere, and closes it again. */
export const Shortcut = meta.story({
	render: () => <StoryApp path={APPROVALS} />,
	play: async ({ canvas, userEvent }) => {
		await canvas.findByRole("button", { name: "Search" });
		await userEvent.keyboard(SHORTCUT);
		await openedDialog();
		await userEvent.keyboard(SHORTCUT);
		await waitFor(() => expect(screen.queryByRole("dialog", { name: "Search" })).toBeNull());
	},
});

/** On a phone, Search in Home's header opens it over the whole screen, and Close closes it. */
export const OnAPhone = meta.story({
	globals: { viewport: { value: "iphone12", isRotated: false } },
	render: () => <StoryApp path={HOME} />,
	play: async ({ userEvent }) => {
		const home = await screen.findByRole("region", { name: "Home" });
		await userEvent.click(within(home).getByRole("button", { name: "Search" }));
		const dialog = await openedDialog();
		// Its layout's size, as it is scaled up to full size while it opens.
		await expect(dialog.offsetWidth).toBe(window.innerWidth);
		await expect(dialog.offsetHeight).toBe(window.innerHeight);
		// The keyboard leaves less of the screen: it ends there, from the top.
		document.documentElement.style.setProperty("--visible-height", "500px");
		await waitFor(() => expect(dialog.offsetHeight).toBe(500));
		await expect(dialog.offsetTop).toBe(0);
		await expect(within(dialog).getByRole("option", { name: ASK })).toBeVisible();
		await userEvent.click(within(dialog).getByRole("button", { name: "Close" }));
		await waitFor(() => expect(screen.queryByRole("dialog", { name: "Search" })).toBeNull());
	},
});

/** On a phone the message has room for the words around a match, above its author and date. */
export const MessagesOnAPhone = meta.story({
	globals: { viewport: { value: "iphone12", isRotated: false } },
	render: () => <StoryApp path={HOME} />,
	play: async ({ userEvent }) => {
		const home = await screen.findByRole("region", { name: "Home" });
		await userEvent.click(within(home).getByRole("button", { name: "Search" }));
		const dialog = await openedDialog();
		await userEvent.type(within(dialog).getByRole("combobox"), "launch");
		const message = await within(dialog).findByRole("option", {
			name: /move the launch to Thursday/,
		});
		await expect(within(message).getByText("launch")).toBeVisible();
	},
});

/** On a phone, opened from the tabs, which typing puts away, focus goes back to Home's Search. */
export const BackOnAPhone = meta.story({
	globals: { viewport: { value: "iphone12", isRotated: false } },
	render: () => <StoryApp path={HOME} />,
	play: async ({ userEvent }) => {
		const home = await screen.findByRole("region", { name: "Home" });
		within(screen.getByRole("navigation", { name: "Tabs" }))
			.getByRole("link", { name: "Home" })
			.focus();
		await userEvent.keyboard(SHORTCUT);
		await openedDialog();
		await userEvent.keyboard("{Escape}");
		await waitFor(() => expect(within(home).getByRole("button", { name: "Search" })).toHaveFocus());
	},
});

/** On a phone turned on its side, it fills the screen too. */
export const OnATurnedPhone = meta.story({
	globals: { viewport: { value: "phoneOnItsSide", isRotated: false } },
	render: () => <StoryApp path={HOME} />,
	play: async ({ userEvent }) => {
		const home = await screen.findByRole("region", { name: "Home" });
		await userEvent.click(within(home).getByRole("button", { name: "Search" }));
		const dialog = await openedDialog();
		await expect(dialog.offsetWidth).toBe(window.innerWidth);
	},
});

/**
 * Wide enough for the dialog, as a tablet or a phone on its side is, with a
 * keyboard leaving little of the screen, it ends above the keyboard, and
 * scrolls to asking.
 */
export const AboveTheKeyboard = meta.story({
	render: () => <StoryApp path={APPROVALS} />,
	play: async ({ canvas, userEvent }) => {
		const { dialog, box } = await openFromTheSidebar(canvas, userEvent);
		document.documentElement.style.setProperty("--visible-height", "145px");
		await userEvent.type(box, QUESTION);
		await waitFor(() =>
			expect(within(dialog).getByRole("status")).toHaveTextContent("Nothing matches"),
		);
		await expect(dialog.offsetTop + dialog.offsetHeight).toBeLessThanOrEqual(145);
		await expect(dialog.scrollHeight).toBeGreaterThan(dialog.clientHeight);
	},
});

/**
 * Wide enough for the dialog, with a keyboard leaving even less, the results
 * keep a row, which the dialog scrolls to.
 */
export const ResultsAboveTheKeyboard = meta.story({
	parameters: {
		a11y: {
			config: {
				rules: [
					// The preview's own, which a story's rules replace: Frimousse numbers its grid from 0.
					{
						id: "aria-valid-attr-value",
						selector: "*:not([frimousse-row]):not([frimousse-emoji])",
					},
					// Results that scroll are reached from the box, whose arrow keys scroll the one they
					// highlight into view. axe asks the region itself to take focus, which no part of a
					// listbox but its options may.
					{ id: "scrollable-region-focusable", enabled: false },
				],
			},
		},
	},
	render: () => <StoryApp path={APPROVALS} />,
	play: async ({ canvas, userEvent }) => {
		const { dialog, box } = await openFromTheSidebar(canvas, userEvent);
		document.documentElement.style.setProperty("--visible-height", "120px");
		await userEvent.type(box, "launch");
		await within(dialog).findByRole("option", { name: /^Launch plan for Q1/ });
		// The results, which scroll on their own, come first in the list, before asking.
		const results = within(dialog).getByRole("listbox").firstElementChild;
		await expect(results?.clientHeight).toBeGreaterThanOrEqual(44);
	},
});

/** With a bot open, global search returns focus to the workspace column on Escape. */
export const FromWorkspaceColumn = meta.story({
	render: () => <StoryApp path={chatPath(growthDesk)} />,
	play: async ({ canvas, userEvent }) => {
		await canvas.findByRole("navigation", { name: "Projects and bots" });
		const search = canvas.getByRole("button", { name: "Search" });
		await userEvent.click(search);
		await openedDialog();
		await userEvent.keyboard("{Escape}");
		await waitFor(() => expect(screen.queryByRole("dialog", { name: "Search" })).toBeNull());
		await expect(search).toHaveFocus();
	},
});

/** A member with no personal bot has nothing to ask, so a search that finds nothing says only that. */
export const WithoutAPersonalBot = meta.story({
	render: () => <StoryApp path={APPROVALS} />,
	beforeEach({ msw }) {
		msw.use(...appHandlers({ bots: storyBots.filter((bot) => bot.visibility !== "personal") }));
	},
	play: async ({ canvas, userEvent }) => {
		const { dialog, box } = await openFromTheSidebar(canvas, userEvent);
		await userEvent.type(box, "zzz");
		await waitFor(() =>
			expect(within(dialog).getByRole("status")).toHaveTextContent("Nothing matches"),
		);
		await expect(within(dialog).queryByRole("option")).toBeNull();
	},
});
