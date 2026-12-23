import type { ListedRun, ProjectChat } from "@sugabots/contracts";
import { listedChat } from "@sugabots/contracts/testing";
import { HttpResponse, http } from "msw";
import { expect, screen, spyOn, type UserEventObject, waitFor } from "storybook/test";
import preview from "#storybook/preview";
import { growthDesk, revenue, storyBots } from "@/shell/story-fixtures.test-support.ts";
import {
	appHandlers,
	chatPath,
	StoryApp,
	storyChatFor,
	storyProjectChatFor,
	storyWorkspace,
} from "@/story-app.test-support.tsx";

const API = import.meta.env.VITE_API_URL as string;

/** Growth Desk's own chat, which has no Rename chat, and a project's, which has. */
const botChat = storyChatFor(growthDesk);
const projectChat = storyProjectChatFor(revenue);
/** A row's name starts with its chat's title, followed by the rest of the row. */
const botChatRow = new RegExp(`^${botChat.title}`);

const ranAt = "2026-09-18T07:00:00.000Z";

/** A finished run of one of Growth Desk's automations, still open. */
const run: ListedRun = {
	id: "0199a3a0-0000-7000-8000-00000000f001",
	automationId: "0199a3a0-0000-7000-8000-00000000f000",
	workspaceId: storyWorkspace.id,
	botId: growthDesk.id,
	chatId: "0199a3a0-0000-7000-8000-00000000f101",
	rootChatId: "0199a3a0-0000-7000-8000-00000000f100",
	automationName: "Overnight outbound",
	instructions: "Check overnight outbound mail.",
	trigger: { kind: "routine", scheduledAt: ranAt, acceptedAt: ranAt },
	state: "completed",
	error: null,
	posted: true,
	acceptedAt: ranAt,
	startedAt: ranAt,
	finishedAt: ranAt,
	resolvedAt: null,
	lastMovedAt: ranAt,
};

const botPage = `/${storyWorkspace.slug}/bots/${growthDesk.handle}`;
const projectPage = `/${storyWorkspace.slug}/projects/${revenue.slug}`;

async function openMenuOf(userEvent: UserEventObject, row: Element) {
	await userEvent.pointer({ keys: "[MouseRight]", target: row });
	await waitFor(() => expect(screen.getByRole("menu")).toBeVisible());
}

function menuItems() {
	return screen.getAllByRole("menuitem").map((item) => item.textContent);
}

/**
 * Clicks a menu item that closes the menu, and waits until it has closed,
 * so the next step finds the page rather than the menu, or opens it afresh.
 */
async function chooseAndClose(userEvent: UserEventObject, item: HTMLElement) {
	await userEvent.click(item);
	await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
}

const meta = preview.meta({
	title: "Views/ChatContextMenu",
	parameters: { layout: "fullscreen" },
	beforeEach({ msw, parameters }) {
		// The chats and runs as the server keeps them, which the menu's actions change.
		const chats = new Map<string, ProjectChat>([
			[botChat.id, botChat],
			[projectChat.id, projectChat],
		]);
		const unreadIn = new Map([
			[botChat.id, 2],
			[run.chatId, 1],
		]);
		let runs = [run];
		const runsOf = (projectId: unknown) => (projectId === growthDesk.defaultProjectId ? runs : []);
		const mayResolve = parameters.mayResolve !== false;
		const bots = storyBots.map((bot) =>
			bot.id === growthDesk.id && !mayResolve
				? {
						...bot,
						permissions: {
							...bot.permissions,
							resources: { ...bot.permissions.resources, resolveChats: false },
						},
					}
				: bot,
		);
		msw.use(
			http.get(`${API}/projects/:projectId/chats`, ({ params }) =>
				HttpResponse.json({
					chats: [...chats.values()]
						.filter((chat) => chat.projectId === params.projectId)
						.map((chat) => listedChat(chat, { unreadMessages: unreadIn.get(chat.id) ?? 0 })),
					automations: [],
					runs: runsOf(params.projectId).map((one) => ({
						chatId: one.chatId,
						unreadMessages: unreadIn.get(one.chatId) ?? 0,
						needsApproval: false,
						mentionsYou: false,
					})),
				}),
			),
			http.get(`${API}/projects/:projectId/runs`, ({ params, request }) => {
				const resolution = new URL(request.url).searchParams.get("resolution");
				return HttpResponse.json({
					items: runsOf(params.projectId).filter(
						(one) => !resolution || (one.resolvedAt === null) === (resolution === "open"),
					),
					nextCursor: null,
				});
			}),
			http.post(`${API}/chats/:chatId/read`, ({ params }) => {
				unreadIn.set(String(params.chatId), 0);
				return new HttpResponse(null, { status: 204 });
			}),
			http.delete(`${API}/projects/${revenue.id}/chats/${projectChat.id}`, () => {
				chats.delete(projectChat.id);
				return new HttpResponse(null, { status: 204 });
			}),
			http.put(`${API}/chats/:chatId/name`, async ({ params, request }) => {
				const { name } = (await request.json()) as { name: string };
				const chat = chats.get(String(params.chatId));
				if (chat) chats.set(chat.id, { ...chat, title: name });
				return new HttpResponse(null, { status: 204 });
			}),
			http.put(`${API}/chats/:chatId/resolved`, async ({ params, request }) => {
				const { resolved } = (await request.json()) as { resolved: boolean };
				const resolvedAt = resolved ? "2026-09-18T10:00:00.000Z" : null;
				const chat = chats.get(String(params.chatId));
				if (chat) chats.set(chat.id, { ...chat, resolvedAt });
				runs = runs.map((one) => (one.chatId === params.chatId ? { ...one, resolvedAt } : one));
				return new HttpResponse(null, { status: 204 });
			}),
			...appHandlers({ bots }),
		);
	},
});

/**
 * Right-clicking a chat with messages the member hasn't read offers Mark as
 * read, which unbolds it. A bot's own chat has no Rename chat, as its header
 * has none.
 */
export const MarkingAChatAsRead = meta.story({
	render: () => <StoryApp path={botPage} />,
	play: async ({ canvas, userEvent }) => {
		const title = await canvas.findByText(botChat.title);
		await expect(title).toHaveStyle({ fontWeight: "600" });
		await openMenuOf(userEvent, title);
		await expect(menuItems()).toEqual(["Mark as read", "Copy link", "Resolve"]);
		await chooseAndClose(userEvent, screen.getByRole("menuitem", { name: "Mark as read" }));
		await waitFor(() => expect(title).toHaveStyle({ fontWeight: "400" }));

		await openMenuOf(userEvent, title);
		await expect(menuItems()).toEqual(["Copy link", "Resolve"]);
	},
});

/** Rename chat, for whoever may change the project, opens the dialog its header opens. */
export const RenamingAChat = meta.story({
	render: () => <StoryApp path={projectPage} />,
	play: async ({ canvas, userEvent }) => {
		const row = await canvas.findByRole("link", { name: new RegExp(`^${projectChat.title}`) });
		await openMenuOf(userEvent, row);
		await chooseAndClose(userEvent, screen.getByRole("menuitem", { name: "Rename chat" }));
		const name = await screen.findByRole("textbox", { name: "Name" });
		await userEvent.clear(name);
		await userEvent.type(name, "Q4 planning");
		await userEvent.click(screen.getByRole("button", { name: "Save" }));
		await expect(await canvas.findByRole("link", { name: /^Q4 planning/ })).toBeVisible();
	},
});

/** Deleting a shared chat from the sidebar asks first and then removes its row. */
export const DeletingAChat = meta.story({
	render: () => <StoryApp path={projectPage} />,
	play: async ({ canvas, userEvent }) => {
		const row = await canvas.findByRole("link", { name: new RegExp(`^${projectChat.title}`) });
		await openMenuOf(userEvent, row);
		await chooseAndClose(userEvent, screen.getByRole("menuitem", { name: "Delete chat" }));
		const dialog = await screen.findByRole("dialog");
		await expect(dialog).toHaveTextContent(projectChat.title);
		await expect(row).toBeInTheDocument();
		await userEvent.click(screen.getByRole("button", { name: "Delete chat" }));
		await waitFor(() => expect(row).not.toBeInTheDocument());
	},
});

/**
 * Copy link puts the chat's full address on the clipboard. Chosen here with the
 * keyboard, it closes the menu and leaves focus on the row.
 */
export const CopyingAChatsLink = meta.story({
	render: () => <StoryApp path={botPage} />,
	play: async ({ canvas, userEvent }) => {
		const copied = spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
		try {
			const row = await canvas.findByRole("link", { name: botChatRow });
			await openMenuOf(userEvent, row);
			await userEvent.keyboard("{ArrowDown}{ArrowDown}");
			await expect(screen.getByRole("menuitem", { name: "Copy link" })).toHaveFocus();
			await userEvent.keyboard("{Enter}");
			await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
			await expect(copied).toHaveBeenCalledWith(
				new URL(chatPath(growthDesk), window.location.origin).href,
			);
			await expect(row).toHaveFocus();
		} finally {
			copied.mockRestore();
		}
	},
});

/** Resolve folds a chat away with the resolved chats, where its menu offers Reopen instead. */
export const ResolvingAChat = meta.story({
	render: () => <StoryApp path={botPage} />,
	play: async ({ canvas, userEvent }) => {
		await openMenuOf(userEvent, await canvas.findByRole("link", { name: botChatRow }));
		await chooseAndClose(userEvent, screen.getByRole("menuitem", { name: "Resolve" }));
		await userEvent.click(await canvas.findByRole("button", { name: /^Resolved/ }));

		await openMenuOf(userEvent, await canvas.findByRole("link", { name: botChatRow }));
		await expect(menuItems()).toEqual(["Copy link", "Reopen"]);
		await chooseAndClose(userEvent, screen.getByRole("menuitem", { name: "Reopen" }));
		await waitFor(() => expect(canvas.queryByRole("button", { name: /^Resolved/ })).toBeNull());
		await expect(canvas.getByRole("link", { name: botChatRow })).toBeVisible();
	},
});

/**
 * A run's menu has no Rename chat, as a run goes by its automation's name.
 * Resolve folds it away with the resolved chats.
 */
export const ResolvingARun = meta.story({
	render: () => <StoryApp path={botPage} />,
	play: async ({ canvas, userEvent }) => {
		const name = new RegExp(`^${run.automationName}`);
		await openMenuOf(userEvent, await canvas.findByRole("link", { name }));
		await expect(menuItems()).toEqual(["Mark as read", "Copy link", "Resolve"]);
		await chooseAndClose(userEvent, screen.getByRole("menuitem", { name: "Resolve" }));
		// The open and resolved runs refresh independently, so wait for each.
		await waitFor(() => expect(canvas.queryByRole("link", { name })).toBeNull());
		await expect(await canvas.findByRole("button", { name: /^Resolved/ })).toBeVisible();
	},
});

/** A member who may not resolve the bot's chats isn't offered Resolve. */
export const ForAMemberWhoMayNotResolve = meta.story({
	parameters: { mayResolve: false },
	render: () => <StoryApp path={botPage} />,
	play: async ({ canvas, userEvent }) => {
		await openMenuOf(userEvent, await canvas.findByRole("link", { name: botChatRow }));
		await expect(menuItems()).toEqual(["Mark as read", "Copy link"]);
	},
});
