import {
	botParticipantOf,
	type ChatDetails,
	type ChatMessageItem,
	type ListedRun,
	type Message,
	type ProjectChat,
	streamEvent,
} from "@sugabots/contracts";
import { BadRequest, Conflict, NotFound } from "@sugabots/contracts/http";
import { listedChat, type TestConnector, testMember } from "@sugabots/contracts/testing";
import { userText } from "@sugabots/errors";
import { onlineManager } from "@tanstack/react-query";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	apiAnswers,
	bots,
	controlledEventStream,
	linear,
	MODELS,
	mount,
	onWideScreen,
	open,
	pendingAnswer,
	projects,
	sam,
	serveConnectors,
	serveProjectRuns,
	triager,
	writeDraft,
} from "@/api.test-support.tsx";
import { client } from "@/client.test-support.ts";
import { FakeRequest, stubAttachmentUploads } from "@/lib/attachment-upload.test-support.ts";
import { CHAT_NOT_STARTED } from "@/lib/chats.ts";
import { recordSending, settleNotSent } from "@/lib/unsent-messages.ts";
import { CONTRIBUTOR_IN_PROJECT } from "@/projects.test-support.ts";

import { chatDetailsFixture, robin } from "./chat-fixtures.test-support.ts";

vi.mock("@/api.ts", () => import("@/client.test-support.ts"));

/*
 * A project's chat and its automation are the project's, not its default bot's:
 * what opens from them opens on the project's pages.
 */

const project = projects[1] as (typeof projects)[number];
/** The project's default bot, which uses no computer of its own. */
const lead = bots.find((bot) => bot.id === project.leadBotId) as (typeof bots)[number];
const leadParticipant = botParticipantOf(lead);
/** Another of the project's bots. */
const other = bots.find((bot) => bot.id !== lead.id) as (typeof bots)[number];
const otherParticipant = botParticipantOf(other);
const chatId = "0199a3a0-0000-7000-8000-0000000003e1";
const feedId = "0199a3a0-0000-7000-8000-0000000003e2";
const runChatId = "0199a3a0-0000-7000-8000-0000000003e3";
const automationId = "0199a3a0-0000-7000-8000-0000000003e4";
const at = "2026-09-18T08:00:00.000Z";

const chat: ProjectChat = {
	kind: "project_chat",
	id: chatId,
	workspaceId: project.workspaceId,
	projectId: project.id,
	botId: null,
	title: "Pricing review",
	resolvedAt: null,
	createdAt: at,
	updatedAt: at,
};
const run: ListedRun = {
	id: "0199a3a0-0000-7000-8000-0000000003e5",
	automationId,
	workspaceId: project.workspaceId,
	botId: lead.id,
	chatId: runChatId,
	rootChatId: feedId,
	automationName: "Weekly pricing check",
	instructions: "Check competitors' prices.",
	trigger: { kind: "webhook", receivedAt: at, idempotencyKey: null, payload: {} },
	state: "completed",
	error: null,
	posted: true,
	acceptedAt: at,
	startedAt: at,
	finishedAt: at,
	resolvedAt: null,
	lastMovedAt: at,
};
/** The default bot's reply in the project's chat. */
const result: Message = {
	id: "0199a3a0-0000-7000-8000-0000000003f1",
	chatId,
	author: leadParticipant,
	status: "complete",
	parts: [{ type: "text", text: "Prices are unchanged." }],
	content: "Prices are unchanged.",
	createdAt: at,
};

/**
 * A connector of the project `projectId` named `name`, whose sign-in the
 * server refused: its tokens cleared, so signed out and marked expired.
 */
function expiredConnector(id: string, projectId: string, name: string): TestConnector {
	return {
		id,
		workspaceId: project.workspaceId,
		projectId,
		name,
		handle: name.toLowerCase(),
		url: `https://mcp.${name.toLowerCase()}.example/mcp`,
		kind: "mcp",
		auth: "oauth",
		signedIn: false,
		signInExpired: true,
		secretHeader: null,
		hasSecret: false,
		appSettingsUrl: null,
		status: "connected",
		tools: [],
		lastTestError: null,
		connectedBy: null,
		signedInAs: null,
		createdAt: at,
	};
}

const projectChatDetails = chatDetailsFixture(chat, {
	participants: [leadParticipant],
	projectBots: [leadParticipant, otherParticipant],
	membersReachingProject: [robin],
});

function serveLeadWithoutModel() {
	const noModel = { ...lead, model: null };
	client.api.bots.list.mockReturnValue(Effect.succeed([noModel, other, linear]));
	client.api.projects.listBots.mockReturnValue(Effect.succeed([noModel, other]));
}

/** Answers the models the member can use with `models` alone. */
function serveModels(models: readonly { modelId: string; directChatsOnly?: true }[]) {
	client.api.modelProviders.listEnabledModels.mockReturnValue(
		Effect.succeed({
			models: models.map((model) => ({
				providerId: "0199a3a0-0000-7000-8000-0000000000c3",
				providerName: "ChatGPT",
				providerBuiltIn: "chatgpt",
				displayName: null,
				capabilities: ["tools"],
				...model,
			})),
			defaultModel: null,
		}),
	);
}

function servePrivateBots() {
	client.api.projects.list.mockReturnValue(Effect.succeed([{ ...project, visibility: "private" }]));
	client.api.bots.list.mockReturnValue(Effect.succeed([linear]));
	client.api.projects.listBots.mockReturnValue(
		Effect.succeed([
			// The API leaves out a chosen model the member may not see.
			{ ...lead, visibility: "private", model: undefined },
			{ ...other, visibility: "private", model: null },
		]),
	);
}

const chats: Record<string, ChatDetails> = {
	[chatId]: projectChatDetails({ messages: [result] }),
	[feedId]: projectChatDetails({
		chat: { id: feedId, rootChatId: feedId, kind: "automation_feed" },
		automation: {
			id: automationId,
			projectId: project.id,
			state: "enabled",
			failed: false,
			pausedAfterFailures: false,
		},
	}),
};

beforeEach(() => {
	localStorage.clear();
	apiAnswers();
	client.api.chats.projectChats.mockReturnValue(
		Effect.succeed({ chats: [listedChat(chat)], automations: [], runs: [] }),
	);
	client.api.chats.get.mockImplementation(({ params }: { params: { chatId: string } }) =>
		Effect.succeed(chats[params.chatId]),
	);
	client.api.chats.messages.mockImplementation(({ params }: { params: { chatId: string } }) =>
		Effect.succeed({
			items: (chats[params.chatId]?.messages ?? []).map((message) => ({
				kind: "message" as const,
				message,
			})),
			nextCursor: null,
		}),
	);
});

/**
 * The project's chat holding two of Robin's edit requests for the project's
 * deck, the first with a picture, which the project's Files list beside
 * another deck.
 */
function serveRequestedDeck() {
	const deck = {
		id: "0199a3a0-0000-7000-8000-000000000f01",
		chatId: null,
		kind: "slides" as const,
		title: "Launch deck",
		version: 1,
		createdAt: at,
		updatedAt: at,
		createdBy: null,
	};
	const image = {
		type: "file" as const,
		id: "0199a3a0-0000-7000-8000-000000000f02",
		name: "image.png",
		contentType: "image/png",
		size: 100,
	};
	// Its text is what the editor wrote for the bot; the chat shows the instruction.
	const request = {
		...result,
		author: robin,
		parts: [image],
		fileEdit: { fileId: deck.id, botId: lead.id, instruction: "Add the image" },
	};
	const again = { ...request, id: "0199a3a0-0000-7000-8000-000000000f03", parts: [] };
	client.api.chats.get.mockReturnValue(
		Effect.succeed(projectChatDetails({ messages: [request, again] })),
	);
	client.api.chats.messages.mockReturnValue(
		Effect.succeed({
			items: [request, again].map((message) => ({ kind: "message", message })),
			nextCursor: null,
		}),
	);
	client.api.files.listInProject.mockReturnValue(
		Effect.succeed([
			deck,
			{ ...deck, id: "another-file", title: "Other deck" },
			{ ...deck, id: image.id, kind: "upload", title: image.name, original: image },
		]),
	);
	client.api.files.get.mockReturnValue(
		Effect.succeed({
			...deck,
			content: "",
			shownVersion: { number: 1, createdAt: at, author: null },
		}),
	);
	client.api.files.versions.mockReturnValue(Effect.succeed([]));
	return { deck, image, request };
}

describe("a project's chat", () => {
	const link = `/suga/projects/${project.slug}/${chatId}`;

	it("hides a refused chat even when listed and reopens it when access returns", async () => {
		onWideScreen();
		const updates = controlledEventStream();
		client.events.workspace.mockReturnValue(updates.stream);
		client.api.chats.get.mockReturnValue(
			Effect.fail(new NotFound({ message: userText`No such chat` })),
		);
		mount(link);
		await screen.findByText("Chat not found");
		expect(screen.queryByText(result.content)).toBeNull();
		expect(screen.queryByText(chat.title)).toBeNull();

		client.api.chats.get.mockReturnValue(Effect.succeed(chats[chatId]));
		updates.emit(streamEvent("reach.changed", { about: { kind: "workspace" } }));
		await screen.findByText(result.content);
		await screen.findByRole("link", { name: new RegExp(chat.title) });
	});

	it("reopens a chat when access returns before the original refusal arrives", async () => {
		onWideScreen();
		const updates = controlledEventStream();
		client.events.workspace.mockReturnValue(updates.stream);
		const first = pendingAnswer();
		client.api.chats.get.mockReturnValue(first.effect);
		mount(link);
		await screen.findByText(chat.title);

		client.api.chats.get.mockReturnValue(Effect.succeed(chats[chatId]));
		await act(async () =>
			updates.emit(
				streamEvent("reach.changed", { about: { kind: "project", projectId: project.id } }),
			),
		);
		first.answer(Effect.fail(new NotFound({ message: userText`No such chat` })));
		await screen.findByText(result.content);
	});

	it("keeps a deleted chat closed when an earlier stream refresh finishes", async () => {
		onWideScreen();
		const updates = controlledEventStream();
		const events = controlledEventStream();
		client.events.workspace.mockReturnValue(updates.stream);
		client.events.chat.mockReturnValue(events.stream);
		mount(link);
		await screen.findByText(result.content);

		const earlier = pendingAnswer();
		client.api.chats.get.mockClear().mockReturnValueOnce(earlier.effect);
		events.emit(streamEvent("ready"));
		await waitFor(() => expect(client.api.chats.get).toHaveBeenCalled());
		const removed = Effect.fail(new NotFound({ message: userText`No such chat` }));
		client.api.chats.get.mockReturnValue(removed);
		client.api.chats.messages.mockReturnValue(removed);
		client.api.chats.projectChats.mockReturnValue(
			Effect.succeed({ chats: [], automations: [], runs: [] }),
		);
		updates.emit(
			streamEvent("reach.changed", {
				about: { kind: "project", projectId: project.id, deletedChatId: chatId },
			}),
		);
		await screen.findByText("Chat not found");
		await act(async () => earlier.answer(Effect.succeed(chats[chatId])));
		// Let React Query deliver any update from the late response.
		await act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
		expect(screen.queryByText(result.content)).toBeNull();
		screen.getByText("Chat not found");
	});

	it("keeps previously loaded chats pending while access cannot be checked offline", async () => {
		onWideScreen();
		const updates = controlledEventStream();
		client.events.workspace.mockReturnValue(updates.stream);
		mount(`/suga/projects/${project.slug}`);
		await screen.findByText(chat.title);
		try {
			onlineManager.setOnline(false);
			updates.emit(streamEvent("reach.changed", { about: { kind: "workspace" } }));
			await screen.findByRole("status", { name: "Loading chats" });
			expect(screen.queryByText(chat.title)).toBeNull();
			expect(screen.queryByText("No chats yet")).toBeNull();
		} finally {
			onlineManager.setOnline(true);
		}
		await screen.findByText(chat.title);
	});

	it("hides run titles when the project refuses its history and the other refreshes fail", async () => {
		onWideScreen();
		const updates = controlledEventStream();
		client.events.workspace.mockReturnValue(updates.stream);
		serveProjectRuns([run]);
		mount(`/suga/projects/${project.slug}`);
		fireEvent.click(await screen.findByRole("button", { name: /^Automation runs/ }));
		await screen.findByText(run.automationName);
		const failed = Effect.fail(new BadRequest({ message: userText`Couldn't refresh` }));
		client.api.projects.list.mockReturnValue(failed);
		client.api.automations.projectRuns.mockReturnValue(failed);
		client.api.chats.projectChats.mockReturnValue(
			Effect.fail(new NotFound({ message: userText`No such project` })),
		);
		updates.emit(streamEvent("reach.changed", { about: { kind: "workspace" } }));
		await screen.findByText("Couldn't load these chats.");
		expect(screen.queryByText(run.automationName)).toBeNull();
	});

	it("opens a chat from its own response while the project list is loading", async () => {
		onWideScreen();
		client.api.chats.projectChats.mockReturnValue(Effect.never);
		mount(link);
		await screen.findByText(result.content);
		expect(client.api.chats.get).toHaveBeenCalledOnce();
	});

	it("keeps chat titles visible through another member's role change but rechecks them on yours", async () => {
		onWideScreen();
		const updates = controlledEventStream();
		client.events.workspace.mockReturnValue(updates.stream);
		mount(`/suga/projects/${project.slug}`);
		await screen.findByText(chat.title);

		client.api.chats.projectChats.mockClear().mockReturnValue(Effect.never);
		updates.emit(
			streamEvent("reach.changed", { about: { kind: "membership", memberId: robin.id } }),
		);
		await waitFor(() => expect(client.api.chats.projectChats).toHaveBeenCalled());
		expect(screen.getByText(chat.title)).toBeDefined();

		updates.emit(streamEvent("reach.changed", { about: { kind: "membership", memberId: sam.id } }));
		await waitFor(() => expect(screen.queryByText(chat.title)).toBeNull());
	});

	it("keeps a rename open when someone joins but acts on lost access even during that refresh", async () => {
		onWideScreen();
		const updates = controlledEventStream();
		client.events.workspace.mockReturnValue(updates.stream);
		mount(link);
		open(await screen.findByRole("button", { name: `More for ${chat.title}` }));
		fireEvent.click(await screen.findByRole("menuitem", { name: "Rename chat" }));
		const name = await screen.findByRole("textbox", { name: "Name" });
		fireEvent.change(name, { target: { value: "Pricing plans" } });

		client.api.chats.projectChats.mockClear().mockReturnValue(Effect.never);
		updates.emit(
			streamEvent("reach.changed", { about: { kind: "project", projectId: project.id } }),
		);
		await waitFor(() => expect(client.api.chats.projectChats).toHaveBeenCalled());
		expect(screen.getByDisplayValue("Pricing plans")).toBeDefined();

		client.api.chats.projectChats.mockReturnValue(
			Effect.fail(new NotFound({ message: userText`No such project` })),
		);
		updates.emit(streamEvent("reach.changed", { about: { kind: "workspace" } }));
		await waitFor(() => expect(screen.queryByDisplayValue("Pricing plans")).toBeNull());
	});

	it("keeps a recent chat through a refresh and removes it immediately on deletion", async () => {
		onWideScreen();
		localStorage.setItem(
			`sugabots-recent-chats:${sam.id}:${project.workspaceId}`,
			JSON.stringify([{ chatId, projectId: project.id }]),
		);
		const updates = controlledEventStream();
		client.events.workspace.mockReturnValue(updates.stream);
		mount("/suga/approvals");
		fireEvent.click(await screen.findByRole("button", { name: "Search" }));
		const search = within(await screen.findByRole("dialog", { name: "Search" }));
		await search.findByText(chat.title);
		const refresh = pendingAnswer();
		client.api.chats.projectChats.mockReturnValue(refresh.effect);
		await act(async () => updates.emit(streamEvent("chat.changed", { chatId })));
		await waitFor(() => expect(client.api.chats.projectChats).toHaveBeenCalledTimes(2));
		expect(search.getByText(chat.title)).toBeDefined();
		const recheck = pendingAnswer();
		client.api.chats.projectChats.mockReturnValue(recheck.effect);
		updates.emit(
			streamEvent("reach.changed", {
				about: { kind: "project", projectId: project.id, deletedChatId: chatId },
			}),
		);
		await waitFor(() => expect(search.queryByText(chat.title)).toBeNull());
		await act(async () => {
			refresh.answer(Effect.succeed({ chats: [listedChat(chat)], automations: [], runs: [] }));
			recheck.answer(Effect.fail(new NotFound({ message: userText`No such project` })));
		});
		expect(search.queryByText(chat.title)).toBeNull();
	});

	it("lets a Contributor following a link resolve a chat without offering deletion", async () => {
		onWideScreen();
		client.api.projects.list.mockReturnValue(
			Effect.succeed([{ ...project, permissions: CONTRIBUTOR_IN_PROJECT }]),
		);
		client.api.chats.setResolved.mockReturnValue(Effect.void);
		mount(link);
		await screen.findByText(result.content);
		expect(screen.queryByRole("button", { name: `More for ${chat.title}` })).toBeNull();
		fireEvent.click(await screen.findByRole("button", { name: "Resolve" }));
		await waitFor(() =>
			expect(client.api.chats.setResolved).toHaveBeenCalledWith({
				params: { chatId },
				payload: { resolved: true },
			}),
		);
	});

	it("returns a Manager to the project after confirming deletion of the open chat", async () => {
		onWideScreen();
		client.api.chats.remove.mockReturnValue(Effect.void);
		const { router } = mount(link);
		await screen.findByText(result.content);
		open(await screen.findByRole("button", { name: `More for ${chat.title}` }));
		fireEvent.click(await screen.findByRole("menuitem", { name: "Delete chat" }));
		const dialog = within(await screen.findByRole("dialog"));
		expect(client.api.chats.remove).not.toHaveBeenCalled();
		client.api.chats.projectChats.mockReturnValue(
			Effect.succeed({ chats: [], automations: [], runs: [] }),
		);
		fireEvent.click(dialog.getByRole("button", { name: "Delete chat" }));
		await waitFor(() =>
			expect(router.state.location.pathname).toBe(`/suga/projects/${project.slug}`),
		);
		expect(client.api.chats.remove).toHaveBeenCalledWith({
			params: { projectId: project.id, chatId },
		});
		fireEvent.click(await screen.findByRole("button", { name: "Search" }));
		const search = await screen.findByRole("dialog", { name: "Search" });
		expect(within(search).queryByText(chat.title)).toBeNull();
	});

	it("uses the current chat list for recent titles, even when the browser saved an older one", async () => {
		onWideScreen();
		localStorage.setItem(
			`sugabots-recent-chats:${sam.id}:${project.workspaceId}`,
			JSON.stringify([{ chatId, projectId: project.id, title: "Old title" }]),
		);
		const listing = pendingAnswer();
		client.api.chats.projectChats.mockReturnValue(listing.effect);
		const updates = controlledEventStream();
		client.events.workspace.mockReturnValue(updates.stream);
		mount("/suga/approvals");
		fireEvent.click(await screen.findByRole("button", { name: "Search" }));
		const search = within(await screen.findByRole("dialog", { name: "Search" }));
		expect(search.queryByText("Old title")).toBeNull();
		listing.answer(Effect.succeed({ chats: [listedChat(chat)], automations: [], runs: [] }));
		await search.findByText(chat.title);

		client.api.chats.projectChats.mockReturnValue(
			Effect.fail(new NotFound({ message: userText`No such project` })),
		);
		updates.emit(streamEvent("chat.changed", { chatId }));
		await waitFor(() => expect(search.queryByText(chat.title)).toBeNull());
		expect(search.queryByText("Old title")).toBeNull();
	});

	it("keeps the project shortcut stable while loading and follows the open chat until deletion", async () => {
		const updates = controlledEventStream();
		client.events.workspace.mockReturnValue(updates.stream);
		onWideScreen();
		const earlier = { ...chat, id: "0199a3a0-0000-7000-8000-0000000003e6", title: "Earlier" };
		localStorage.setItem(
			`sugabots-recent-chats:${sam.id}:${project.workspaceId}`,
			JSON.stringify([{ chatId: earlier.id, projectId: project.id }]),
		);
		const listing = pendingAnswer();
		client.api.chats.projectChats.mockReturnValue(listing.effect);
		const home = `/suga/projects/${project.slug}`;
		mount(home);
		const sidebar = within(await screen.findByRole("navigation", { name: "Projects and bots" }));
		const shortcut = () => sidebar.getByRole("link", { name: project.name }).getAttribute("href");
		await waitFor(() => expect(shortcut()).toBe(home));
		listing.answer(
			Effect.succeed({ chats: [listedChat(chat), listedChat(earlier)], automations: [], runs: [] }),
		);
		const openChat = await screen.findByText(chat.title);
		expect(shortcut()).toBe(home);
		fireEvent.click(openChat);
		await screen.findByText(result.content);
		expect(shortcut()).toBe(link);

		client.api.chats.get.mockReturnValue(
			Effect.fail(new NotFound({ message: userText`No such chat` })),
		);
		client.api.chats.projectChats.mockReturnValue(
			Effect.succeed({ chats: [], automations: [], runs: [] }),
		);
		updates.emit(
			streamEvent("reach.changed", {
				about: { kind: "project", projectId: project.id, deletedChatId: chatId },
			}),
		);
		await screen.findByText("Chat not found");
		expect(screen.queryByText(result.content)).toBeNull();
		expect(shortcut()).toBe(home);
	});

	it("shows an edit request as a card naming its file and bot, whose View opens the file at the request", async () => {
		const { deck, image, request } = serveRequestedDeck();
		const { router } = mount(`/suga/projects/${project.slug}/${chatId}`);
		const asked = await screen.findAllByRole("group", {
			name: `Edit request for “${deck.title}” sent to ${lead.name}`,
		});
		expect(asked).toHaveLength(2);
		const first = within(asked[0] as HTMLElement);
		expect(first.getByText("Add the image")).toBeDefined();
		expect(screen.queryByText(request.content)).toBeNull();
		expect(screen.queryByText("File context")).toBeNull();
		expect(screen.getByRole("button", { name: `Open ${image.name}` })).toBeDefined();
		expect(first.getByText(robin.name)).toBeDefined();

		fireEvent.click(first.getByRole("button", { name: "View" }));
		await waitFor(() =>
			expect(router.state.location.search).toEqual({ file: deck.id, message: request.id }),
		);
		expect(router.state.location.pathname).toBe(`/suga/projects/${project.slug}/${chatId}`);
		await screen.findByRole("heading", { name: deck.title });
		expect(client.api.files.get).toHaveBeenCalledWith({ params: { fileId: deck.id } });
	});

	it("opens the project deck requested in chat alongside its uploaded picture", async () => {
		const { deck, image } = serveRequestedDeck();
		mount(`/suga/projects/${project.slug}/${chatId}`);
		fireEvent.click(await screen.findByRole("button", { name: "Details" }));
		const panel = within(await screen.findByRole("complementary", { name: "Details" }));
		expect(await panel.findByRole("button", { name: image.name })).toBeDefined();
		const open = await panel.findByRole("button", { name: deck.title });
		expect(panel.queryByText("Other deck")).toBeNull();
		expect(document.title).toBe("Pricing review - Suga Workspace");
		fireEvent.click(open);
		await screen.findByRole("heading", { name: deck.title });
		expect(client.api.files.get).toHaveBeenCalledWith({ params: { fileId: deck.id } });
		expect(document.title).toBe("Launch deck - Suga Workspace");
		expect(document.head.querySelectorAll("title")).toHaveLength(1);

		const file = screen.getByRole("region", { name: deck.title });
		fireEvent.click(within(file).getByRole("button", { name: "Close" }));
		await waitFor(() => expect(document.title).toBe("Pricing review - Suga Workspace"));
		expect(document.head.querySelectorAll("title")).toHaveLength(1);
	});

	it("adds a live participant without linking their handle in messages sent before they joined", async () => {
		const content = `Earlier @${robin.handle} mention`;
		const earlier = { ...result, content, parts: [{ type: "text" as const, text: content }] };
		client.api.chats.get.mockReturnValue(
			Effect.succeed(
				projectChatDetails({
					messages: [earlier],
					membersReachingProject: [{ ...robin, handleSince: "2026-09-19T08:00:00.000Z" }],
				}),
			),
		);
		client.api.chats.messages.mockReturnValue(
			Effect.succeed({
				items: [{ kind: "message", message: earlier }],
				nextCursor: null,
			}),
		);
		const updates = controlledEventStream();
		client.events.chat.mockReturnValue(updates.stream);
		mount(`/suga/projects/${project.slug}/${chatId}`);
		await waitFor(() => expect(client.events.chat).toHaveBeenCalledWith(chatId));
		fireEvent.click(await screen.findByRole("button", { name: "Details" }));
		const panel = within(await screen.findByRole("complementary", { name: "Details" }));
		await panel.findByText(lead.name);
		expect(panel.queryByText(robin.name)).toBeNull();

		const question = {
			...result,
			id: "0199a3a0-0000-7000-8000-0000000003f9",
			author: robin,
			createdAt: "2026-09-20T08:00:00.000Z",
		};
		updates.emit(streamEvent("message.created", { chatId, message: question }));
		await panel.findByText(robin.name);
		screen.getByText(content);
	});

	it("shows the project's computer, which its default bot works on whether or not it has one of its own", async () => {
		client.api.computerProviders.access.mockReturnValue(Effect.succeed({ enabled: true }));
		mount(`/suga/projects/${project.slug}/${chatId}`);

		fireEvent.click(await screen.findByRole("button", { name: "Details" }));
		const sidebar = await screen.findByRole("complementary", { name: "Details" });
		await within(sidebar).findByRole("button", { name: "Not running" });
	});

	it("says who will answer a draft that mentions someone: the bots it mentions, else the lead, which may let one for members pass", async () => {
		mount(`/suga/projects/${project.slug}/${chatId}`);
		const composer = await screen.findByLabelText(`Message ${chat.title}`);
		expect(screen.queryByText(/will reply here/)).toBeNull();

		writeDraft(composer, `@${other.handle} can you check?`);
		await screen.findByText(`${other.name} will reply here.`);

		writeDraft(composer, `@${robin.handle} can you check?`);
		await screen.findByText(`${lead.name} may reply.`);
	});

	it("promises no reply to a draft for members when the lead has no model to answer with", async () => {
		serveLeadWithoutModel();
		mount(`/suga/projects/${project.slug}/${chatId}`);

		writeDraft(await screen.findByRole("textbox"), `@${robin.handle} can you check?`);

		await screen.findByLabelText(`Message ${robin.name}`);
		expect(screen.queryByText(`${lead.name} may reply.`)).toBeNull();
	});

	it("checks the private lead and holds a draft for a private bot with no model", async () => {
		servePrivateBots();
		mount(`/suga/projects/${project.slug}/${chatId}`);
		const composer = await screen.findByRole("textbox");

		writeDraft(composer, `@${robin.handle} can you check?`);
		await screen.findByText(`${lead.name} may reply.`);

		writeDraft(composer, `@${other.handle} can you check?`);
		await screen.findByText(`${other.name} has no model yet.`, {
			exact: false,
		});
		const send = screen.getByRole("button", { name: "Send message" }) as HTMLButtonElement;
		expect(send.disabled).toBe(true);
		expect(screen.queryByText(`${other.name} will reply here.`)).toBeNull();

		writeDraft(composer, "Can you check?");
		await waitFor(() => expect(send.disabled).toBe(false));
		expect(screen.queryByText(/has no model yet/)).toBeNull();
	});

	it("checks a restored recipient missing from the project list before resending", async () => {
		const draft = "Can you check the prices?";
		const retryKey = "unconfirmed-prices";
		recordSending(sam.id, chatId, {
			draft,
			sent: { retryKey, bots: [{ ...otherParticipant, handle: lead.handle }], files: [] },
		});
		settleNotSent(sam.id, chatId, retryKey);
		client.api.projects.listBots.mockReturnValueOnce(Effect.succeed([lead]));
		mount(`/suga/projects/${project.slug}/${chatId}`);
		await screen.findByText(draft);
		const send = screen.getByRole("button", { name: "Send message" });
		const retry = await screen.findByRole("button", { name: "Retry loading project bots" });
		expect(send.hasAttribute("disabled")).toBe(true);
		fireEvent.click(retry);
		await waitFor(() => expect(send.hasAttribute("disabled")).toBe(false));
		expect(screen.getByRole("textbox").textContent).toBe(draft);
		expect(client.api.chats.send).not.toHaveBeenCalled();
		fireEvent.click(send);
		await waitFor(() =>
			expect(client.api.chats.send).toHaveBeenCalledWith(
				expect.objectContaining({
					payload: expect.objectContaining({ message: `@${other.handle} ${draft}` }),
				}),
			),
		);
	});

	it("names a bot once when the draft both replies to it and mentions it", async () => {
		mount(`/suga/projects/${project.slug}/${chatId}`);
		const composer = await screen.findByRole("textbox");
		const answer = (await screen.findByText("Prices are unchanged.")).closest("article");
		fireEvent.click(within(answer as HTMLElement).getByRole("button", { name: "Reply" }));

		writeDraft(composer, `@${lead.handle} can you check?`);

		await screen.findByText(`${lead.name} will reply here.`);
	});

	it("warns only about expired project sign-ins, never the member's private ones with the bot", async () => {
		serveConnectors(
			expiredConnector("0199a3a0-0000-7000-8000-0000000003f2", project.id, "Linear"),
			expiredConnector("0199a3a0-0000-7000-8000-0000000003f3", lead.defaultProjectId, "Sentry"),
		);
		mount(`/suga/projects/${project.slug}/${chatId}`);
		await screen.findByRole("button", { name: `Sign in to Linear for ${project.name}` });
		expect(screen.queryByText(/Sentry/)).toBeNull();
	});

	it("titles its computer's desktop with the project", async () => {
		mount(`/suga/projects/${project.slug}/${chatId}?desktop=true`);

		await screen.findByRole("region", { name: `${project.name}'s computer` });
	});

	it("keeps its desktop beneath the settings it opens on a phone, and goes back to it as it was", async () => {
		const { router } = mount(`/suga/projects/${project.slug}/${chatId}?desktop=true`);
		const desktop = await screen.findByRole("region", { name: `${project.name}'s computer` });

		fireEvent.click(await within(desktop).findByRole("link", { name: "Set up computers" }));
		await screen.findByRole("heading", { name: "Computers", level: 1 });
		expect(desktop.isConnected).toBe(true);
		fireEvent.click(screen.getByRole("link", { name: "Back" }));

		await waitFor(() => expect(router.state.location.search).toEqual({ desktop: true }));
		expect(screen.getByRole("region", { name: `${project.name}'s computer` })).toBe(desktop);
	});
});

describe("a project's new chat", () => {
	const path = `/suga/projects/${project.slug}/new`;

	const label = `Message ${project.name}`;
	const uploaded = {
		id: "0199a3a0-0000-7000-8000-000000000f02",
		name: "prices.txt",
		contentType: "text/plain",
		size: 6,
	};
	beforeEach(() => {
		stubAttachmentUploads();
		client.api.chats.removeFile.mockReturnValue(Effect.void);
	});
	afterEach(() => vi.unstubAllGlobals());

	function dropPrices(composer: HTMLElement) {
		const file = new File(["Prices"], uploaded.name, { type: uploaded.contentType });
		fireEvent.drop(composer, { dataTransfer: { types: ["Files"], files: [file] } });
		return file;
	}

	async function chooseBot(name: string) {
		fireEvent.click(screen.getByRole("combobox", { name: /^Bot: / }));
		fireEvent.click(await screen.findByRole("option", { name: new RegExp(`^${name}`) }));
		return screen.findByLabelText(`Message ${name}`);
	}

	function missingPrices() {
		const message = userText`A file is no longer available`;
		return Effect.fail(
			new BadRequest({
				message,
				error: { _tag: "UnsentAttachmentsNotFound", userMessage: message, isRetryable: false },
				details: { missingFileIds: [uploaded.id] },
			}),
		);
	}

	it("keeps a late refusal with the original bot when a different draft is open on Home", async () => {
		onWideScreen();
		const sending = pendingAnswer();
		client.api.chats.startProjectChat.mockReturnValue(sending.effect);
		client.api.bots.list.mockReturnValue(Effect.succeed([triager, linear]));
		mount("/suga");
		dropPrices(await screen.findByLabelText(`Message ${triager.name}`));
		await act(async () => FakeRequest.made[0]?.answer(201, uploaded));
		const start = () => screen.getByRole("button", { name: "Start chat" });
		await waitFor(() => expect(start()).toHaveProperty("disabled", false));
		fireEvent.click(start());
		await waitFor(() => expect(client.api.chats.startProjectChat).toHaveBeenCalledOnce());
		const other = await chooseBot(linear.name);
		const file = new File(["Review"], "notes.txt", { type: "text/plain" });
		fireEvent.drop(other, { dataTransfer: { types: ["Files"], files: [file] } });
		await act(async () =>
			FakeRequest.made[1]?.answer(201, {
				...uploaded,
				id: "0199a3a0-0000-7000-8000-000000000f03",
				name: file.name,
			}),
		);
		await act(async () => sending.answer(missingPrices()));
		await waitFor(() => expect(start()).toHaveProperty("disabled", false));
		expect(screen.getByRole("button", { name: "Remove notes.txt" })).toBeDefined();
		await chooseBot(triager.name);
		await screen.findByText(/attach the file again/);
		expect(screen.getByRole("button", { name: "Remove prices.txt" })).toBeDefined();
		expect(screen.queryByRole("button", { name: "Remove notes.txt" })).toBeNull();
		await chooseBot(linear.name);
		expect(start()).toHaveProperty("disabled", false);
		expect(client.api.chats.removeFile).not.toHaveBeenCalled();
	});

	it("keeps draft text and uploads with the selected bot when switching on Home", async () => {
		onWideScreen();
		client.api.bots.list.mockReturnValue(Effect.succeed([triager, linear]));
		mount("/suga");
		const composer = await screen.findByLabelText(`Message ${triager.name}`);
		writeDraft(composer, "Please review");
		dropPrices(composer);
		await act(async () => FakeRequest.made[0]?.answer(201, uploaded));
		await screen.findByRole("button", { name: "Remove prices.txt" });

		expect((await chooseBot(linear.name)).textContent).toBe("");
		expect(screen.queryByRole("button", { name: "Remove prices.txt" })).toBeNull();
		expect((await chooseBot(triager.name)).textContent).toBe("Please review");
		await screen.findByRole("button", { name: "Remove prices.txt" });
		expect(FakeRequest.made).toHaveLength(1);
	});

	it("finishes an upload after leaving and keeps each member's draft separate", async () => {
		mount(path);
		const draft = await screen.findByLabelText(label);
		writeDraft(draft, "Please review");
		dropPrices(draft);
		cleanup();
		mount(path, { member: { ...sam, id: robin.id } });
		expect((await screen.findByLabelText(label)).textContent).toBe("");
		await act(async () => FakeRequest.made[0]?.answer(201, uploaded));
		expect(screen.queryByRole("button", { name: "Remove prices.txt" })).toBeNull();
		cleanup();
		mount(path);
		expect((await screen.findByLabelText(label)).textContent).toBe("Please review");
		await screen.findByRole("button", { name: "Remove prices.txt" });
		expect(FakeRequest.made).toHaveLength(1);
		expect(screen.getByRole("button", { name: "Start chat" }).hasAttribute("disabled")).toBe(false);
	});

	it.each(["", "Check the prices"])(
		"uploads before Send and retries the whole first message %j without uploading again",
		async (message) => {
			const send = client.api.chats.startProjectChat;
			send
				.mockReturnValueOnce(Effect.fail(new Conflict({ message: userText`Try again.` })))
				.mockReturnValue(Effect.succeed({ chat, message: result }));
			const { router } = mount(path);
			const composer = await screen.findByLabelText(label);
			if (message) writeDraft(composer, message);
			const file = dropPrices(composer);
			const start = screen.getByRole("button", { name: "Start chat" });
			expect(start.hasAttribute("disabled")).toBe(true);
			expect(send).not.toHaveBeenCalled();
			expect(FakeRequest.made[0]?.url).toContain(`/projects/${project.id}/uploads`);
			expect(FakeRequest.made[0]?.body).toBe(file);
			await act(async () => FakeRequest.made[0]?.answer(201, uploaded));
			fireEvent.click(start);
			await screen.findByText(CHAT_NOT_STARTED);
			expect(screen.getByRole("button", { name: "Remove prices.txt" })).toBeTruthy();
			expect(send).toHaveBeenCalledWith({
				params: { projectId: project.id },
				payload: expect.objectContaining({
					message,
					retryKey: expect.any(String),
					attachments: [uploaded.id],
				}),
			});
			fireEvent.click(start);
			await waitFor(() =>
				expect(router.state.location.pathname).toBe(`/suga/projects/${project.slug}/${chatId}`),
			);
			expect(send).toHaveBeenCalledTimes(2);
			expect(send.mock.calls[1]).toEqual(send.mock.calls[0]);
			expect(FakeRequest.made).toHaveLength(1);
			expect(client.api.chats.removeFile).not.toHaveBeenCalled();
		},
	);

	it("locks files during Send and removes a discarded upload from its project", async () => {
		const sending = pendingAnswer();
		client.api.chats.startProjectChat
			.mockReturnValueOnce(sending.effect)
			.mockReturnValue(Effect.succeed({ chat, message: result }));
		mount(path);
		const composer = await screen.findByLabelText(label);
		writeDraft(composer, "Check the prices");
		dropPrices(composer);
		await act(async () => FakeRequest.made[0]?.answer(201, uploaded));
		const start = screen.getByRole("button", { name: "Start chat" });
		fireEvent.click(start);
		await screen.findByText("Sending…");
		expect(screen.getByRole("button", { name: "Remove prices.txt" }).hasAttribute("disabled")).toBe(
			true,
		);
		fireEvent.paste(composer, {
			clipboardData: { types: ["Files"], files: [new File(["Prices"], "late.txt")] },
		});
		expect(FakeRequest.made).toHaveLength(1);
		sending.answer(Effect.fail(new Conflict({ message: userText`Try again.` })));
		await screen.findByText(CHAT_NOT_STARTED);
		fireEvent.click(screen.getByRole("button", { name: "Remove prices.txt" }));
		expect(client.api.chats.removeFile).toHaveBeenCalledWith({
			params: { projectId: project.id, fileId: uploaded.id },
		});
		expect(screen.queryByText(CHAT_NOT_STARTED)).toBeNull();
		fireEvent.click(start);
		await waitFor(() =>
			expect(client.api.chats.startProjectChat).toHaveBeenLastCalledWith({
				params: { projectId: project.id },
				payload: {
					message: "Check the prices",
					retryKey: expect.any(String),
					timeZone: expect.any(String),
				},
			}),
		);
	});

	it("keeps a valid upload ready when another expires after a reload", async () => {
		mount(path);
		dropPrices(await screen.findByLabelText(label));
		await act(async () => FakeRequest.made[0]?.answer(201, uploaded));
		const second = new File(["Review"], "notes.txt", { type: "text/plain" });
		const kept = { ...uploaded, id: "0199a3a0-0000-7000-8000-000000000f03", name: second.name };
		fireEvent.drop(screen.getByLabelText(label), {
			dataTransfer: { types: ["Files"], files: [second] },
		});
		await act(async () => FakeRequest.made[1]?.answer(201, kept));
		cleanup();
		client.api.chats.startProjectChat.mockReturnValue(missingPrices());
		mount(path);
		await screen.findByRole("button", { name: "Remove prices.txt" });
		const start = screen.getByRole("button", { name: "Start chat" });
		await waitFor(() => expect(start.hasAttribute("disabled")).toBe(false));
		fireEvent.click(start);
		await screen.findByText(/attach the file again/);
		expect(start.hasAttribute("disabled")).toBe(true);
		expect(screen.queryByRole("button", { name: "Retry prices.txt" })).toBeNull();
		expect(client.api.chats.removeFile).not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole("button", { name: "Remove prices.txt" }));
		await waitFor(() => expect(start).toHaveProperty("disabled", false));
		client.api.chats.startProjectChat.mockReturnValue(Effect.succeed({ chat, message: result }));
		fireEvent.click(start);
		await waitFor(() =>
			expect(client.api.chats.startProjectChat).toHaveBeenLastCalledWith({
				params: { projectId: project.id },
				payload: expect.objectContaining({
					message: "",
					retryKey: expect.any(String),
					attachments: [kept.id],
				}),
			}),
		);
		expect(FakeRequest.made).toHaveLength(2);
	});

	it("waits for a first send already in progress when the member leaves and comes back", async () => {
		const sending = pendingAnswer();
		client.api.chats.startProjectChat.mockReturnValue(sending.effect);
		const { router } = mount(path);
		writeDraft(await screen.findByLabelText(label), "Check the prices");
		fireEvent.click(screen.getByRole("button", { name: "Start chat" }));
		await screen.findByText("Sending…");
		await router.navigate({ to: `/suga/projects/${project.slug}/${chatId}` });
		await screen.findByRole("log", { name: "Chat messages" });
		expect((await screen.findByLabelText(`Message ${chat.title}`)).textContent).toBe("");
		await router.navigate({ to: path });
		await screen.findByText("Sending…");
		expect(screen.getByRole("button", { name: "Start chat" }).hasAttribute("disabled")).toBe(true);
		sending.answer(Effect.succeed({ chat, message: result }));
		await waitFor(() => expect(screen.getByLabelText(label).textContent).toBe(""));
		expect(router.state.location.pathname).toBe(path);
		expect(client.api.chats.startProjectChat).toHaveBeenCalledTimes(1);
	});

	it("uses private bots in the project even when neither is in the workspace list", async () => {
		servePrivateBots();
		mount(path);
		const composer = await screen.findByLabelText(`Message ${project.name}`);
		await screen.findByText(`${lead.name} will reply here.`);
		writeDraft(composer, "Check the prices");
		const start = screen.getByRole("button", { name: "Start chat" });
		expect(start.hasAttribute("disabled")).toBe(false);

		writeDraft(composer, `@${other.handle} check the prices`);
		await screen.findByText(`${other.name} has no model yet.`, { exact: false });
		expect(start.hasAttribute("disabled")).toBe(true);
		expect(screen.queryByText(/will reply here/)).toBeNull();
	});

	it("allows sending to a bot with a hidden model when the model list fails to load", async () => {
		servePrivateBots();
		client.api.modelProviders.listEnabledModels.mockReturnValue(
			Effect.fail(new NotFound({ message: userText`Models not found` })),
		);
		mount(path);
		writeDraft(await screen.findByLabelText(label), "Check the prices");
		await waitFor(() =>
			expect(screen.getByRole("button", { name: "Start chat" })).toHaveProperty("disabled", false),
		);
	});

	it("enables member messages when the project has no bots", async () => {
		client.api.projects.list.mockReturnValue(
			Effect.succeed([{ ...project, leadBotId: null, botCount: 0 }]),
		);
		client.api.projects.listBots.mockReturnValue(Effect.succeed([]));
		mount(path);
		const composer = await screen.findByLabelText(`Message ${project.name}`);
		writeDraft(composer, "Hello team");
		await waitFor(() =>
			expect(screen.getByRole("button", { name: "Start chat" }).hasAttribute("disabled")).toBe(
				false,
			),
		);
		expect(screen.queryByText(/will reply here/)).toBeNull();
	});

	it("waits for the project bots before promising a reply or sending the draft", async () => {
		const loading = pendingAnswer();
		client.api.projects.listBots.mockReturnValue(loading.effect);
		mount(path);
		const composer = await screen.findByLabelText(`Message ${project.name}`);
		writeDraft(composer, `@${other.handle} check the prices`);
		const start = screen.getByRole("button", { name: "Start chat" });
		expect(start.hasAttribute("disabled")).toBe(true);
		expect(screen.queryByText(/will reply here/)).toBeNull();

		loading.answer(Effect.succeed([lead, other]));
		await screen.findByText(`${other.name} will reply here.`);
		expect(start.hasAttribute("disabled")).toBe(false);
	});

	it("keeps the draft when retrying after the project replaced its lead", async () => {
		client.api.projects.listBots.mockReturnValue(Effect.succeed([other]));
		mount(path);
		const retry = await screen.findByRole("button", { name: "Retry loading project bots" });
		const composer = screen.getByLabelText(`Message ${project.name}`);
		writeDraft(composer, "Check the prices");
		client.api.projects.list.mockReturnValue(Effect.succeed([{ ...project, leadBotId: other.id }]));
		fireEvent.click(retry);

		await screen.findByText(`${other.name} will reply here.`);
		expect(composer.textContent).toBe("Check the prices");
		expect(client.api.chats.startProjectChat).not.toHaveBeenCalled();
	});

	it("waits for members only when a mention could change who replies", async () => {
		const members = pendingAnswer();
		client.api.projects.listMembersReaching.mockReturnValue(members.effect);
		mount(path);
		const composer = await screen.findByLabelText(`Message ${project.name}`);
		await screen.findByText(`${lead.name} will reply here.`);
		writeDraft(composer, `@${other.handle} check prices`);
		await screen.findByText(`${other.name} will reply here.`);
		writeDraft(composer, "@here check prices");
		await screen.findByText(`${lead.name} may reply.`);

		writeDraft(composer, `@${robin.handle} check prices`);
		expect(screen.queryByText(/will reply here|may reply/)).toBeNull();
		members.answer(Effect.succeed([robin]));
		await screen.findByText(`${lead.name} may reply.`);
	});

	it("can retry loading members for a draft the lead cannot answer", async () => {
		serveLeadWithoutModel();
		client.api.projects.listMembersReaching
			.mockReturnValueOnce(Effect.fail(new Conflict({ message: userText`Try again.` })))
			.mockReturnValue(Effect.succeed([robin]));
		mount(path);
		const composer = await screen.findByLabelText(`Message ${project.name}`);
		writeDraft(composer, `@${robin.handle} check prices`);
		const start = screen.getByRole("button", { name: "Start chat" });
		const retry = await screen.findByRole("button", { name: "Retry loading project members" });
		expect(start.hasAttribute("disabled")).toBe(true);
		expect(screen.queryByText(/has no model yet/)).toBeNull();
		fireEvent.click(retry);
		await waitFor(() => expect(start.hasAttribute("disabled")).toBe(false));
		expect(composer.textContent).toContain("check prices");
		expect(client.api.chats.startProjectChat).not.toHaveBeenCalled();
	});

	it("shows who replies to an edited draft after a failed start", async () => {
		client.api.chats.startProjectChat.mockReturnValue(
			Effect.fail(new Conflict({ message: userText`Try again.` })),
		);
		mount(path);
		const composer = await screen.findByLabelText(`Message ${project.name}`);
		await screen.findByText(`${lead.name} will reply here.`);
		writeDraft(composer, "Check prices");
		fireEvent.click(screen.getByRole("button", { name: "Start chat" }));
		await screen.findByText(CHAT_NOT_STARTED);
		writeDraft(composer, `@${other.handle} check prices`);
		expect(screen.queryByText(CHAT_NOT_STARTED)).toBeNull();
		await screen.findByText(`${other.name} will reply here.`);
	});

	it("starts a chat for a bot with a model, though the lead has none", async () => {
		serveLeadWithoutModel();
		mount(path);
		const composer = await screen.findByLabelText(`Message ${project.name}`);

		writeDraft(composer, "Check the prices");
		await screen.findByText(`${lead.name} has no model yet.`, {
			exact: false,
		});
		const start = screen.getByRole("button", { name: "Start chat" }) as HTMLButtonElement;
		expect(start.disabled).toBe(true);

		writeDraft(composer, `@${other.handle} check the prices`);
		await waitFor(() => expect(screen.queryByText(/has no model yet/)).toBeNull());
		expect(start.disabled).toBe(false);
	});

	it.each([
		{ role: "owner" as const, wayForward: "Enable a model for projects and automations." },
		{
			role: "editor" as const,
			wayForward: "Ask a workspace Admin to enable a model for projects and automations.",
		},
	])(
		"offers no other model to choose when the $role's only work in direct chats",
		async ({ role, wayForward }) => {
			apiAnswers({ role });
			serveModels([{ modelId: lead.model as string, directChatsOnly: true }]);
			mount(path);

			await screen.findByRole("textbox", {
				description: `${lead.name}'s model only works in direct chats. ${wayForward}`,
			});
			expect(screen.queryByRole("link", { name: /Choose/ })).toBeNull();
			expect(
				screen
					.queryByRole("link", { name: "Enable a model for projects and automations" })
					?.getAttribute("href"),
			).toBe(role === "owner" ? `${path}?settings=providers` : undefined);
		},
	);

	it("names several bots that can't reply once, with a link or whom to ask for each", async () => {
		const readOnly = { ...linear.permissions, update: false };
		const [first, second] = [lead, other].map((bot) => ({ ...bot, model: "retired-model" }));
		const third = { ...linear, permissions: readOnly, model: null };
		const fourth = {
			...third,
			id: "0199a3a0-0000-7000-8000-0000000000b9",
			name: "Pricing Analyst",
			handle: "pricing-analyst",
			model: "subscription-model",
		};
		client.api.projects.listBots.mockReturnValue(Effect.succeed([first, second, third, fourth]));
		serveModels([
			{ modelId: MODELS[0] as string },
			{ modelId: "subscription-model", directChatsOnly: true },
		]);
		mount(path);
		writeDraft(
			await screen.findByLabelText(`Message ${project.name}`),
			[lead, other, third, fourth].map((bot) => `@${bot.handle}`).join(" "),
		);

		await screen.findByRole("textbox", {
			description: [
				`Choose models that work in projects for ${lead.name} and ${other.name}.`,
				`${third.name} and ${fourth.name} need models that work in projects.`,
				"Ask a Bot Manager to choose one for each.",
			].join(" "),
		});
		for (const bot of [lead, other]) {
			const link = screen.getByRole("link", { name: `Choose a model for ${bot.name}` });
			expect(link.getAttribute("href")).toBe(`/suga/bots/${bot.handle}/settings`);
		}
		expect(screen.getByRole("button", { name: "Start chat" }).hasAttribute("disabled")).toBe(true);
	});

	it("starts a chat for a member the first message names, though the lead has no model", async () => {
		serveLeadWithoutModel();
		client.api.projects.listMembersReaching.mockReturnValue(
			Effect.succeed([testMember({ id: sam.id, name: sam.name }), robin]),
		);
		mount(path);
		const composer = await screen.findByLabelText(`Message ${project.name}`);

		writeDraft(composer, `@${robin.handle} can you check the prices?`);

		const start = screen.getByRole("button", { name: "Start chat" }) as HTMLButtonElement;
		await waitFor(() => expect(start.disabled).toBe(false));
		expect(screen.queryByText(/has no model yet/)).toBeNull();
	});

	it("offers @here and @channel in the first message, as in any of the project's chats", async () => {
		client.api.projects.listMembersReaching.mockReturnValue(
			Effect.succeed([testMember({ id: sam.id, name: sam.name }), robin]),
		);
		mount(path);
		const composer = await screen.findByLabelText(`Message ${project.name}`);
		await waitFor(() => expect(client.api.projects.listMembersReaching).toHaveBeenCalled());
		writeDraft(composer, "@");

		const list = within(await screen.findByRole("listbox"));
		await list.findByRole("option", { name: new RegExp(robin.name) });
		expect(list.queryByRole("option", { name: new RegExp(sam.name) })).toBeNull();
		list.getByRole("option", { name: /@here/ });
		list.getByRole("option", { name: /@channel/ });
	});
});

describe("a project's automation feed, at its own address", () => {
	const feedPage = `/suga/projects/${project.slug}/${feedId}`;
	const botFeedPage = `/suga/bots/${linear.handle}/chats/${feedId}`;
	const runPage = `/suga/projects/${project.slug}/${runChatId}`;
	const botRunPage = `/suga/bots/${linear.handle}/chats/${runChatId}`;

	it.each([
		{
			source: `/suga/projects/${project.slug}/automations/${automationId}`,
			owner: "project",
			search: "nestedChatPage",
		},
		{
			source: `/suga/bots/${linear.handle}/automations/${automationId}`,
			owner: "bot",
			search: "nestedChatPage",
		},
		{ source: feedPage, owner: "project", search: "nestedChatPage" },
		{ source: feedPage, owner: "project", search: "runChat" },
		{ source: botFeedPage, owner: "bot", search: "runChat" },
		{ source: botFeedPage, owner: "bot", search: "nestedChatPage" },
		{ source: `/suga/chats/${feedId}`, owner: "bot", search: "nestedChatPage" },
		{ source: `/suga/activity/pricing/${feedId}`, owner: "project", search: "threadPage" },
		{ source: `/suga/activity/pricing/${runChatId}`, owner: "bot", search: "threadPage" },
	])("opens the run from a legacy link at $source", async ({ source, owner, search }) => {
		const bot = owner === "bot" ? linear : undefined;
		const projectId = bot?.defaultProjectId ?? project.id;
		const botId = bot?.id ?? null;
		const author = bot ? botParticipantOf(bot) : leadParticipant;
		const destination = bot ? botRunPage : runPage;
		const details = projectChatDetails({
			chat: { id: runChatId, rootChatId: feedId, kind: "run", projectId, botId },
			automationRun: { ...run, botId: author.id },
			participants: [author],
			projectBots: [author],
		});
		client.api.chats.get.mockImplementation(({ params: { chatId } }) =>
			chatId === runChatId ? Effect.succeed(details) : Effect.die(new Error("Unexpected chat")),
		);
		const { router } = mount(`${source}?${search}=${runChatId}`);

		await waitFor(() => expect(router.state.location.href).toBe(destination));
		expect(router.history.canGoBack()).toBe(false);
		await screen.findByRole("textbox", { name: `Message ${author.name} about this run` });
	});

	it("keeps the feed open when an old link names a run from another feed", async () => {
		const elsewhere = projectChatDetails({
			chat: { id: runChatId, rootChatId: chatId, kind: "run" },
			automationRun: run,
		});
		client.api.chats.get.mockImplementation(({ params: { chatId } }) =>
			Effect.succeed(chatId === runChatId ? elsewhere : chats[chatId]),
		);

		const { router } = mount(`${feedPage}?runChat=${runChatId}`);

		await screen.findByLabelText(`Message ${lead.name} about this automation`);
		expect(router.state.location.pathname).toBe(feedPage);
	});

	it("shows the project's default bot in the feed even when only the project lists it", async () => {
		servePrivateBots();
		mount(feedPage);

		const page = within(await screen.findByRole("main"));
		const automations = await page.findByRole("link", { name: "Automations" });
		expect(automations.getAttribute("href")).toBe(`/suga/projects/${project.slug}/automations`);
		await screen.findByText(`${lead.name} answers new questions.`, { exact: false });
	});

	it("keeps questions with the default bot in an untargeted feed when another bot is mentioned", async () => {
		serveFeed([{ ...ranResult, author: otherParticipant }]);
		mount(feedPage);
		const composer = await screen.findByLabelText(`Message ${lead.name} about this automation`);

		writeDraft(composer, `@${other.handle} can you check?`);
		await screen.findByText(`${lead.name} will reply here.`);
		expect(screen.queryByText(`${other.name} will reply here.`)).toBeNull();

		writeDraft(screen.getByRole("textbox"), `@${robin.handle} can you check?`);
		await screen.findByText(`${lead.name} won't reply.`);

		fireEvent.click(screen.getByRole("button", { name: "Reply" }));
		await screen.findByText(`${other.name} won't reply.`);
	});

	it("shows the work a run did over its result, as a chat shows a reply's", async () => {
		serveFeed([{ kind: "message", message: ranResult, runReply: ranResultsReply }]);
		mount(feedPage);

		const posted = (await screen.findByText(ranResult.content)).closest("article") as HTMLElement;
		fireEvent.click(within(posted).getByRole("button", { name: "Worked for 2m 0s" }));

		await within(posted).findByText("Checking this week's price list.");
	});

	it("opens a run chat from the project's sidebar and shows its own messages and composer", async () => {
		onWideScreen();
		serveProjectRuns([run]);
		client.api.chats.get.mockImplementation(({ params: { chatId } }) =>
			Effect.succeed(
				chatId === runChatId
					? projectChatDetails({
							chat: { id: runChatId, rootChatId: feedId, kind: "run" },
							automationRun: { ...run, botId: other.id },
							messages: [{ ...ranResultsReply, author: otherParticipant }],
						})
					: chats[chatId],
			),
		);
		const { router } = mount(`/suga/projects/${project.slug}/${chatId}`);

		fireEvent.click(await screen.findByRole("button", { name: /^Automation runs/ }));
		const runLinkName = new RegExp(run.automationName);
		fireEvent.click(await screen.findByRole("link", { name: runLinkName }));

		await waitFor(() => expect(router.state.location.href).toBe(runPage));
		await screen.findByText("Posted the week's prices.");
		expect(document.title).toBe("Weekly pricing check - Suga Workspace");
		const composer = await screen.findByRole("textbox", {
			name: `Message ${other.name} about this run`,
		});
		expect(screen.getByRole("link", { name: runLinkName }).getAttribute("aria-current")).toBe(
			"page",
		);

		writeDraft(composer, `@${lead.handle} what did you check?`);
		await screen.findByText(`${other.name} will reply here.`);
		expect(screen.queryByText(`${lead.name} will reply here.`)).toBeNull();

		writeDraft(screen.getByRole("textbox"), `@${robin.handle} what did you check?`);
		await screen.findByText(`${other.name} won't reply.`);
	});

	it("links a posted result's heading to the run chat", async () => {
		serveFeed([ranResult]);
		mount(feedPage);

		const heading = await screen.findByRole("link", { name: /^Run (today|yesterday|on )/ });
		expect(heading.getAttribute("href")).toBe(runPage);
	});

	it("lets a Contributor stop a run separately from members' requests in its chat", async () => {
		const reply = { ...result, chatId: runChatId, status: "writing" as const };
		const helper = { ...reply, id: crypto.randomUUID() };
		const otherHelper = { ...reply, id: crypto.randomUUID(), author: otherParticipant };
		const helpersOf = crypto.randomUUID();
		const turnId = crypto.randomUUID();
		const details = projectChatDetails({
			chat: { id: runChatId, rootChatId: feedId, kind: "run" },
			automationRun: { ...run, state: "running", finishedAt: null, posted: false },
			membersReachingProject: [testMember({ id: sam.id, name: sam.name }), robin],
			messages: [reply, helper, otherHelper],
			permissions: {
				approveToolCallsIn: [],
				approveComputerRequests: false,
				interruptTurns: [
					{ replyId: crypto.randomUUID(), turnId: crypto.randomUUID(), partOfRun: true },
					{ replyId: reply.id, turnId, askerId: sam.id },
					{ replyId: helper.id, turnId: crypto.randomUUID(), askerId: robin.id, helpersOf },
					{ replyId: otherHelper.id, turnId: crypto.randomUUID(), askerId: robin.id, helpersOf },
				],
			},
		});
		client.api.projects.list.mockReturnValue(
			Effect.succeed([{ ...project, permissions: CONTRIBUTOR_IN_PROJECT }]),
		);
		client.api.chats.get.mockReturnValue(Effect.succeed(details));
		client.api.chats.interruptTurn.mockReturnValue(Effect.void);
		client.api.automations.stopRun.mockReturnValue(Effect.void);
		mount(runPage);

		open(await screen.findByRole("button", { name: "Interrupt a reply" }));
		const menu = within(await screen.findByRole("menu"));
		expect(menu.getAllByRole("menuitem")).toHaveLength(2);
		menu.getByRole("menuitem", {
			name: `Interrupt ${lead.name} and ${other.name} for ${robin.name}`,
		});
		fireEvent.click(menu.getByRole("menuitem", { name: `Interrupt ${lead.name} for ${sam.name}` }));
		await waitFor(() =>
			expect(client.api.chats.interruptTurn).toHaveBeenCalledExactlyOnceWith({
				params: { chatId: runChatId, turnId },
			}),
		);

		const composer = await screen.findByRole("textbox", {
			name: `Message ${lead.name} about this run`,
		});
		writeDraft(composer, "Still drafting");
		fireEvent.click(screen.getByRole("button", { name: "Stop run" }));
		const dialog = within(await screen.findByRole("dialog", { name: "Stop this run?" }));
		expect(client.api.automations.stopRun).not.toHaveBeenCalled();
		fireEvent.click(dialog.getByRole("button", { name: "Stop run" }));
		await waitFor(() =>
			expect(client.api.automations.stopRun).toHaveBeenCalledExactlyOnceWith({
				params: { projectId: project.id, runId: run.id },
			}),
		);
		expect(client.api.chats.send).not.toHaveBeenCalled();
		expect(composer.textContent).toContain("Still drafting");
	});

	it("shows why a run failed before its bot replied", async () => {
		const error = "The run stopped before the bot could start.";
		const storedTitle = `${run.automationName} - ${run.acceptedAt}`;
		const details = projectChatDetails({
			chat: { id: runChatId, rootChatId: feedId, kind: "run", title: storedTitle },
			automationRun: { ...run, state: "failed", startedAt: null, posted: false, error },
		});
		client.api.chats.get.mockReturnValue(Effect.succeed(details));

		mount(runPage);

		await screen.findByText(error);
		screen.getAllByRole("heading", { name: run.automationName });
		expect(screen.queryAllByText(storedTitle)).toHaveLength(0);
	});

	it("leaves newer messages unread when a run opens at a missing message, until the member goes to the latest", async () => {
		const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
		try {
			const details = projectChatDetails({
				chat: { id: runChatId, rootChatId: feedId, kind: "run" },
				automationRun: run,
				messages: [{ ...ranResultsReply, chatId: runChatId }],
			});
			client.api.chats.get.mockReturnValue(Effect.succeed(details));

			mount(`${runPage}?message=${crypto.randomUUID()}`);

			await screen.findByText("Couldn't find the message you opened in this chat.");
			expect(client.api.chats.markRead).not.toHaveBeenCalled();

			fireEvent.click(screen.getByRole("button", { name: "Go to latest" }));

			await waitFor(() => expect(client.api.chats.markRead).toHaveBeenCalled());
		} finally {
			focus.mockRestore();
		}
	});

	it("explains when the run's bot has left the project", async () => {
		client.api.projects.listBots.mockReturnValue(Effect.succeed([lead]));
		const details = projectChatDetails({
			chat: { id: runChatId, rootChatId: feedId, kind: "run" },
			automationRun: { ...run, botId: other.id },
			participants: [otherParticipant],
			projectBots: [leadParticipant],
		});
		client.api.chats.get.mockReturnValue(Effect.succeed(details));

		mount(runPage);

		await screen.findByText("The bot that ran this can no longer reply here.");
		expect(
			screen.queryByRole("textbox", { name: `Message ${other.name} about this run` }),
		).toBeNull();
	});

	it("keeps a failed run's connector link but offers no retry without a default bot", async () => {
		client.api.projects.list.mockReturnValue(Effect.succeed([{ ...project, leadBotId: null }]));
		serveFailedRun();
		mount(feedPage);

		const fix = await screen.findByRole("link", { name: "Fix connector" });
		expect(fix.getAttribute("href")).toBe(`/suga/projects/${project.slug}/connectors`);
		const settings = await screen.findByRole("link", { name: "Automation settings" });
		expect(settings.getAttribute("href")).toBe(
			`/suga/projects/${project.slug}/automations/${automationId}`,
		);
		expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
	});

	it("offers no Retry on a failed run to a viewer, who may not run it", async () => {
		apiAnswers({ role: "viewer" });
		serveFailedRun();
		mount(feedPage);

		await screen.findByRole("link", { name: "Fix connector" });
		expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
	});

	it("updates an open feed when its target changes to a bot that has since left the project", async () => {
		onWideScreen();
		const updates = controlledEventStream();
		client.events.chat.mockReturnValue(updates.stream);
		client.api.projects.listBots.mockReturnValue(Effect.succeed([lead]));
		serveFailedRun();
		mount(feedPage);
		const composer = await screen.findByLabelText(`Message ${lead.name} about this automation`);
		writeDraft(composer, "Any news?");
		const send = screen.getByRole("button", { name: "Send message" });
		fireEvent.click(screen.getByRole("button", { name: "Details" }));
		await screen.findByText(`Use project default (${lead.name})`);

		serveFailedRun(other.id);
		updates.emit(streamEvent("chat.changed", { chatId: feedId }));
		await screen.findByText(/The named bot is unavailable/);
		await screen.findByText("Bot unavailable");
		expect(composer.textContent).toBe("Any news?");
		expect(send).toHaveProperty("disabled", false);
	});

	it("offers a named bot's retry without a default and explains a refusal", async () => {
		client.api.projects.list.mockReturnValue(Effect.succeed([{ ...project, leadBotId: null }]));
		serveFailedRun(other.id);
		client.api.automations.run.mockReturnValue(
			Effect.fail(new Conflict({ message: userText`The automation is already running.` })),
		);
		mount(feedPage);

		fireEvent.click(await screen.findByRole("button", { name: "Retry" }));

		expect((await screen.findByRole("alert")).textContent).toBe(
			"The automation is already running.",
		);
	});
});

/** The run's result, as its automation's feed shows it. */
const ranResult: Message = {
	...result,
	id: "0199a3a0-0000-7000-8000-0000000003f6",
	chatId: feedId,
	parts: [{ type: "text", text: "Prices are unchanged this week." }],
	content: "Prices are unchanged this week.",
	automationResultOf: {
		runId: run.id,
		chatId: runChatId,
		automationId,
		automationName: run.automationName,
	},
};

/** The reply in the run's own chat that posted `ranResult`, with what it did on the way. */
const ranResultsReply: Message = {
	...ranResult,
	id: "0199a3a0-0000-7000-8000-0000000003fa",
	chatId: runChatId,
	parts: [
		{ type: "text", text: "Checking this week's price list." },
		{
			type: "tool_call",
			id: "0199a3a0-0000-7000-8000-0000000003fb",
			tool: "web_search",
			input: { query: "competitor prices" },
			output: { results: [] },
			status: "completed",
			error: null,
			approval: null,
			atOffset: "Checking this week's price list.".length,
			startedAt: at,
			finishedAt: at,
		},
		{ type: "text", text: "Posted the week's prices." },
	],
	content: "Checking this week's price list.Posted the week's prices.",
	automationResultOf: undefined,
	createdAt: at,
	finishedAt: "2026-09-18T08:02:00.000Z",
};

/**
 * Serves the feed's items a page at a time, newest first: `pages[0]` first,
 * and each later page when the one before it is loaded past.
 */
function serveFeed(...pages: (ChatMessageItem | Message)[][]) {
	const items = pages.map((page) =>
		page.map(
			(item): ChatMessageItem => ("kind" in item ? item : { kind: "message", message: item }),
		),
	);
	const usual = client.api.chats.messages.getMockImplementation();
	client.api.chats.messages.mockImplementation(
		(request: { params: { chatId: string }; query?: { cursor?: string; after?: string } }) => {
			if (request.params.chatId !== feedId) return usual?.(request);
			const { cursor, after } = request.query ?? {};
			const index = Number(cursor ?? after ?? 0);
			return Effect.succeed({
				items: items[index] ?? [],
				nextCursor: index + 1 < items.length ? String(index + 1) : null,
				...(index > 0 && { newerCursor: String(index - 1) }),
			});
		},
	);
}

/**
 * Serves the run as one that failed, the automation's latest, where Retry and
 * Fix connector are offered.
 */
function serveFailedRun(targetBotId: string | null = null) {
	const failed: ListedRun = {
		...run,
		state: "failed",
		error: "The connector refused the request.",
		posted: false,
	};
	serveProjectRuns([failed]);
	// Fix connector is offered on the automation's latest run only.
	client.api.automations.list.mockReturnValue(
		Effect.succeed([
			{
				id: automationId,
				workspaceId: project.workspaceId,
				projectId: project.id,
				name: run.automationName,
				targetBotId,
				instructions: run.instructions,
				triggers: [],
				state: "enabled",
				pausedAfterFailures: false,
				createdById: sam.id,
				createdAt: at,
				updatedAt: at,
				status: {
					failing: true,
					latestRun: {
						id: failed.id,
						state: failed.state,
						posted: failed.posted,
						acceptedAt: failed.acceptedAt,
						error: failed.error,
					},
				},
			},
		]),
	);
	serveFeed([
		{
			kind: "run",
			id: failed.id,
			chatId: failed.chatId,
			automationName: failed.automationName,
			triggerKind: failed.trigger.kind,
			state: failed.state,
			error: failed.error,
			reply: null,
			createdAt: failed.acceptedAt,
		},
	]);
	// Retry and Fix connector are offered while the automation is failing.
	client.api.chats.get.mockImplementation(({ params }: { params: { chatId: string } }) => {
		const details = chats[params.chatId];
		return Effect.succeed(
			params.chatId === feedId && details?.automation
				? {
						...details,
						automation: {
							...details.automation,
							...(targetBotId && { targetBotId }),
							failed: true,
						},
					}
				: details,
		);
	});
}
