import { once } from "node:events";
import { HocuspocusProvider } from "@hocuspocus/provider";
import {
	type ChatDetails,
	MESSAGE_MAX_LENGTH,
	type Message,
	type WrittenFile,
} from "@sugabots/contracts";
import { NotFound } from "@sugabots/contracts/http";
import { LIVE_DOCUMENT_CONTENT } from "@sugabots/contracts/live-document";
import { listedChat } from "@sugabots/contracts/testing";
import { userText } from "@sugabots/errors";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
	act,
	fireEvent,
	render,
	renderHook,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import type { Editor } from "@tiptap/core";
import { Effect } from "effect";
import type { ReactNode } from "react";
import {
	afterAll,
	afterEach,
	beforeEach,
	describe,
	expect,
	it,
	type MockInstance,
	vi,
} from "vitest";
import { WebSocket as NodeWebSocket } from "ws";
import { XmlElement, XmlText } from "yjs";
import { client } from "@/api.ts";
import { FakeRequest, stubAttachmentUploads } from "@/lib/attachment-upload.test-support.ts";
import { fileKey, filesKey } from "@/lib/files.ts";
import { InRoute } from "@/lib/route.test-support.tsx";
import { SessionContext } from "@/lib/session.ts";
import { growthDesk } from "@/shell/story-fixtures.test-support.ts";
import { storyChatFor, storyMember } from "@/story-app.test-support.tsx";
import { TooltipProvider } from "@/ui/tooltip.tsx";
import { FileStage } from "./Files.tsx";
import { LiveDeck } from "./LiveDeck.tsx";
import { LiveDocument } from "./LiveDocument.tsx";
import { LiveFileStage } from "./LiveFileStage.tsx";
import { type Editing, type FileImport, useJoinedDocument } from "./live-editor.tsx";
import { type AskedBot, useAskedBot } from "./live-editor-overlays.tsx";
import { LINKED_IMAGE_LINK, wordImportTestFile } from "./word-import-test-file.test-support.ts";

const { api, origin } = await vi.hoisted(async () => {
	const { fork } = await import("node:child_process");
	const { join } = await import("node:path");
	const child = fork(join(import.meta.dirname, "live-document.test-support.ts"));
	const port = await new Promise<number>((resolve, reject) => {
		const exited = (code: number | null) =>
			reject(new Error(`Sync server exited during startup (${code})`));
		child.once("exit", exited);
		child.once("error", reject);
		child.once("message", (port: number) => {
			child.off("exit", exited);
			child.off("error", reject);
			resolve(port);
		});
	});
	return { api: child, origin: `http://127.0.0.1:${port}` };
});

vi.mock("@/lib/api-url.ts", () => ({ apiBaseUrl: `${origin}/api` }));

// The app is bundled with mammoth's build for browsers, which reads a Word file
// from an `ArrayBuffer`. The build for Node, which tests would get, can't.
vi.mock("mammoth", async () => {
	const { createRequire } = await import("node:module");
	const browserBuild = createRequire(import.meta.url)("mammoth/mammoth.browser.js");
	return { ...browserBuild, default: browserBuild };
});

const FILE_ID = "0199a3a0-0000-7000-8000-000000000002";
/** A document the stand-in API keeps no image for, as when it can't be reached (see the stand-in). */
const UNREACHABLE_FILE_ID = "0199a3a0-0000-7000-8000-000000000005";
/** A document the stand-in API refuses to let the member edit (see the stand-in). */
const FORBIDDEN_FILE_ID = "0199a3a0-0000-7000-8000-0000000000f0";
/** Files the stand-in API holds as decks (see the stand-in); it holds every other as a markdown file. */
const DECK_ID = "0199a3a0-0000-7000-8000-0000000000d1";
const DECK_OPENED_AS_DOCUMENT_ID = "0199a3a0-0000-7000-8000-0000000000d2";

/** The chat a file was made in, and the automation's feed a run's file is asked about in. */
const PLANNER_ID = "0199a3a0-0000-7000-8000-0000000001b1";
const CHAT_ID = "0199a3a0-0000-7000-8000-0000000000c1";
const FEED_ID = "0199a3a0-0000-7000-8000-0000000000c2";

const SAM: Editing = {
	id: "0199a3a0-0000-7000-8000-0000000000f9",
	name: "Sam",
	email: "sam@example.com",
};

beforeEach(() => {
	// Node's own WebSocket, the global here, cannot dispatch jsdom's events.
	vi.stubGlobal("WebSocket", NodeWebSocket);
});
afterAll(async () => {
	const exited = once(api, "exit");
	api.disconnect();
	const [code] = await exited;
	expect(code).toBe(0);
});

/** The editor on `fileId`'s markdown file, as the stage holds it once it has joined the file's live document. */
function LiveDocumentOn({
	fileId,
	title = "Launch plan",
	as = SAM,
	bot,
	onImport = () => {},
}: {
	fileId: string;
	title?: string;
	as?: Editing;
	bot?: AskedBot;
	onImport?: (importWord: FileImport | undefined) => void;
}) {
	const joined = useJoinedDocument({ id: fileId, kind: "markdown" }, as.id);
	if (joined?.state !== "open") return null;
	return (
		<LiveDocument
			joined={joined}
			title={title}
			as={as}
			bot={bot}
			onImport={onImport}
			presenceSlot={document.body}
			statusSlot={null}
		/>
	);
}

function renderEditor(props: Parameters<typeof LiveDocumentOn>[0]) {
	return render(
		<TooltipProvider>
			<LiveDocumentOn {...props} />
		</TooltipProvider>,
	);
}

/** The editor on `fileId`'s document, once it shows, with how to import a Word file into it. */
async function editing(fileId: string, bot?: AskedBot) {
	let importWord: FileImport | undefined;
	const { unmount } = renderEditor({
		fileId,
		bot,
		onImport: (importer) => {
			importWord = importer;
		},
	});
	expect(await screen.findByRole("heading", { name: "Launch plan" })).toBeDefined();
	await waitFor(() => expect(importWord).toBeDefined());
	return { unmount, importWord: (file: File) => importWord?.(file) };
}

/** What the stand-in API's copy of the document holds, as markdown: what reached everyone else. */
async function markdownOf(fileId: string) {
	const held = new Promise<{ markdown: string }>((resolve) => api.once("message", resolve));
	api.send({ fileId, ask: "markdown" });
	return (await held).markdown;
}

/** What the stand-in API answers when asked `ask` about `fileId` (see the stand-in). */
async function answerTo(fileId: string, ask: "count blocks" | "count refusals" | "edit requests") {
	const answer = new Promise((resolve) => api.once("message", resolve));
	api.send({ fileId, ask });
	return await answer;
}

/** The editor drawing the text, which keeps itself on the element it draws into. */
const editorOf = (element: Element) =>
	(element.closest(".ProseMirror") as HTMLElement & { editor: Editor }).editor;

/** Where in the document `words` start. */
function positionOf(editor: Editor, words: string): number {
	let found = -1;
	editor.state.doc.descendants((node, position) => {
		const at = node.isText ? (node.text ?? "").indexOf(words) : -1;
		if (found === -1 && at !== -1) found = position + at;
	});
	return found;
}

describe("a document being edited live", () => {
	it("shows the document, then a bot's change to it and the bot's name as it lands", async () => {
		renderEditor({
			fileId: FILE_ID,
			bot: { id: PLANNER_ID, name: "Planner", handle: "planner", chatId: CHAT_ID },
		});

		expect(await screen.findByRole("heading", { name: "Launch plan" })).toBeDefined();
		expect(screen.getByText("Ship on Friday.")).toBeDefined();

		api.send({ fileId: FILE_ID, ask: "rewrite" });

		await waitFor(() => expect(screen.getByText("Ship on Monday.")).toBeDefined());
		expect(screen.getByRole("img", { name: "Planner" })).toBeDefined();
	});

	it.each(["another file", "version history"])(
		"restores disconnected edits after opening %s",
		async (destination) => {
			const fileId =
				destination === "another file"
					? "0199a3a0-0000-7000-8000-0000000000a8"
					: "0199a3a0-0000-7000-8000-0000000000a9";
			const joinedFile = ({ id }: { id: string }) =>
				useJoinedDocument({ id, kind: "markdown" }, SAM.id);
			let view = renderHook(joinedFile, { initialProps: { id: fileId } });
			await waitFor(() => expect(view.result.current?.state).toBe("open"));
			const provider = view.result.current?.provider;
			if (!provider) throw new Error("File did not open");
			await markdownOf(fileId);
			provider.disconnect();
			await waitFor(() => expect(provider.synced).toBe(false));
			const paragraph = provider.document.getXmlFragment(LIVE_DOCUMENT_CONTENT).get(1);
			const words = paragraph instanceof XmlElement && paragraph.get(0);
			if (!(words instanceof XmlText)) throw new Error("Missing starting paragraph");
			words.insert(words.length, " Drafted offline.");
			expect(provider.hasUnsyncedChanges).toBe(true);

			if (destination === "another file") {
				view.rerender({ id: FILE_ID });
				await waitFor(() => expect(view.result.current?.state).toBe("open"));
				expect(await markdownOf(FILE_ID)).not.toContain("Drafted offline.");
				view.rerender({ id: fileId });
			} else {
				view.unmount();
				view = renderHook(joinedFile, { initialProps: { id: fileId } });
			}
			await waitFor(() => {
				const joined = view.result.current;
				expect(joined?.state).toBe("open");
				expect(joined?.provider.hasUnsyncedChanges).toBe(false);
			});
			expect(await markdownOf(fileId)).toContain("Ship on Friday. Drafted offline.");
		},
	);

	it("stops and says to reload when the document holds a block it cannot, deleting nothing", async () => {
		const fileId = "0199a3a0-0000-7000-8000-000000000003";
		const installed = vi.fn<(importer: FileImport | undefined) => void>();
		renderEditor({ fileId, onImport: installed });
		expect(await screen.findByRole("heading", { name: "Launch plan" })).toBeDefined();

		const staleImport = installed.mock.lastCall?.[0];
		expect(staleImport).toBeDefined();
		// Somebody on a newer version of the app adds a block this editor has no node for.
		api.send({ fileId, ask: "unknown block" });

		expect(await screen.findByRole("alert")).toHaveProperty(
			"textContent",
			expect.stringContaining("Reload to get the latest editor"),
		);
		expect(installed.mock.lastCall).toEqual([undefined]);
		await staleImport?.(new File([], "stale.docx"));
		// The heading, the paragraph and the block from elsewhere are all still in the document.
		expect(await answerTo(fileId, "count blocks")).toEqual({ blocks: 3 });
	});

	it("stops and says to reload, joining no more, when the API refuses it as built for another kind of file", async () => {
		const { result } = renderHook(() =>
			useJoinedDocument({ id: DECK_OPENED_AS_DOCUMENT_ID, kind: "markdown" }, SAM.id),
		);
		await waitFor(() => expect(result.current?.state).toBe("refused"));
		expect(result.current?.provider.configuration.websocketProvider.shouldConnect).toBe(false);
		expect(await answerTo(DECK_OPENED_AS_DOCUMENT_ID, "count refusals")).toEqual({ refusals: 1 });
	});
});

const ignore = () => {};

/** The editor on `fileId`'s deck, as the stage holds it once it has joined the deck's live document. */
function LiveDeckOn({ fileId }: { fileId: string }) {
	const joined = useJoinedDocument({ id: fileId, kind: "slides" }, SAM.id);
	if (joined?.state !== "open") return null;
	return (
		<LiveDeck
			joined={joined}
			title="Launch review"
			as={SAM}
			bot={undefined}
			onPresent={ignore}
			onImport={ignore}
			presenceSlot={document.body}
			statusSlot={null}
		/>
	);
}

describe("a deck being edited live", () => {
	it("lets a viewer page through live slides without editing them", async () => {
		render(
			<TooltipProvider>
				<LiveDeckOn fileId="0199a3a0-0000-7000-8000-0000000000d3" />
			</TooltipProvider>,
		);
		const slide = await screen.findByRole("region", { name: "Current slide" });
		expect(screen.getByLabelText("Launch review").getAttribute("contenteditable")).toBe("false");
		expect(screen.queryByRole("button", { name: "Add text box" })).toBeNull();
		expect(screen.queryByRole("button", { name: "New slide" })).toBeNull();
		fireEvent.click(within(slide).getByRole("button", { name: "Next slide" }));
		expect(await within(slide).findByRole("heading", { name: "Goals" })).toBeDefined();
	});

	it("stops and says to reload when the deck holds a block it cannot, deleting nothing", async () => {
		render(
			<TooltipProvider>
				<LiveDeckOn fileId={DECK_ID} />
			</TooltipProvider>,
		);
		const slide = await screen.findByRole("region", { name: "Current slide" });
		expect(await within(slide).findByRole("heading", { name: "Launch review" })).toBeDefined();

		// Somebody on a newer version of the app adds a block this editor has no node for.
		api.send({ fileId: DECK_ID, ask: "unknown block" });

		expect(await screen.findByRole("alert")).toHaveProperty(
			"textContent",
			expect.stringContaining("Reload to get the latest editor"),
		);
		expect(screen.getByLabelText("Launch review").getAttribute("contenteditable")).toBe("false");
		// Both slides and the block from elsewhere are all still in the deck.
		expect(await answerTo(DECK_ID, "count blocks")).toEqual({ blocks: 3 });
	});
});

async function openRequest(words: string, bot: { name: string }) {
	const editor = editorOf(screen.getByText(words, { exact: false }));
	const start = positionOf(editor, words);
	editor
		.chain()
		.focus()
		.setTextSelection({ from: start, to: start + words.length })
		.run();
	const menu = await screen.findByRole("toolbar", { name: "Selected text" });
	fireEvent.click(within(menu).getByRole("button", { name: "Edit with bot" }));
	return await screen.findByRole("textbox", { name: `What ${bot.name} should change` });
}

describe("the live document stage", () => {
	const at = "2026-09-18T08:00:00.000Z";
	const file: WrittenFile & { kind: "markdown" } = {
		id: FORBIDDEN_FILE_ID,
		chatId: CHAT_ID,
		kind: "markdown",
		title: "Launch plan",
		version: 2,
		createdBy: { botId: growthDesk.id, name: growthDesk.name },
		createdAt: at,
		updatedAt: at,
		content: "# Launch plan\n\nShip on Friday, as version 2 has it.",
		shownVersion: {
			number: 2,
			author: { botId: growthDesk.id, name: growthDesk.name },
			createdAt: at,
		},
	};

	beforeEach(() => {
		vi.spyOn(client.api.workspaces, "list").mockReturnValue(Effect.succeed([]));
		vi.spyOn(client.api.chats, "get").mockReturnValue(
			Effect.succeed(chatDetails({ rootChatId: CHAT_ID, botIds: [growthDesk.id] })),
		);
	});

	function openStage(
		fileId: string,
		{
			onClose = () => {},
			chatId = CHAT_ID,
			lastEditChatId,
			besideChatId,
		}: {
			onClose?: () => void;
			chatId?: string | null;
			lastEditChatId?: string;
			besideChatId?: string;
		} = {},
	) {
		return render(
			<TooltipProvider>
				<InRoute>
					<SessionContext
						value={{ member: storyMember, error: undefined, refresh: async () => {} }}
					>
						<LiveFileStage
							owner={{ bot: growthDesk }}
							file={{ ...file, id: fileId, chatId, lastEditChatId }}
							besideChatId={besideChatId}
							as={SAM}
							versions={[file.shownVersion]}
							now={new Date(at)}
							onVersionChange={() => {}}
							onClose={onClose}
							deletion={undefined}
						/>
					</SessionContext>
				</InRoute>
			</TooltipProvider>,
		);
	}
	it("shows a viewer the live document and its chat without offering edits", async () => {
		vi.spyOn(client.events, "chat").mockReturnValue({
			close() {},
			async *[Symbol.asyncIterator]() {
				yield* [];
			},
		});
		openStage("0199a3a0-0000-7000-8000-0000000000f1", { chatId: null, lastEditChatId: CHAT_ID });
		const editor = editorOf(await screen.findByText("Ship on Friday."));
		expect(editor.isEditable).toBe(false);
		expect(screen.getByText("View only")).toBeDefined();
		expect(screen.queryByRole("button", { name: "Editing" })).toBeNull();
		expect(screen.queryByText("Ship on Friday, as version 2 has it.")).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: "Chat" }));
		const chat = within(await screen.findByRole("complementary", { name: "File chat" }));
		expect(await chat.findByRole("heading", { name: "Launch" })).toBeDefined();
		expect(chat.queryByRole("textbox")).toBeNull();
		expect(chat.queryByRole("button", { name: "Send message" })).toBeNull();
	});

	it("consumes Escape in the edit form before the stage handles it", async () => {
		const close = vi.fn();
		openStage("0199a3a0-0000-7000-8000-0000000000b5", { onClose: close });
		const editor = editorOf(await screen.findByText("Ship on Friday."));
		const from = positionOf(editor, "Friday");
		editor
			.chain()
			.focus()
			.setTextSelection({ from, to: from + "Friday".length })
			.run();
		const menu = await screen.findByRole("toolbar", { name: "Selected text" });
		fireEvent.click(within(menu).getByRole("button", { name: "Edit with bot" }));
		const field = await screen.findByRole("textbox", { name: "What Planner should change" });
		fireEvent.keyDown(field, { key: "Escape" });
		expect(close).not.toHaveBeenCalled();
		expect(field.isConnected).toBe(false);
		fireEvent.keyDown(editor.view.dom, { key: "Escape" });
		expect(close).toHaveBeenCalledOnce();
	});

	it("waits for the live content and falls back to the saved version if the server refuses the member", async () => {
		const closed = vi.spyOn(HocuspocusProvider.prototype, "onClose");
		openStage(file.id);
		expect(await screen.findByText("Opening editor")).toBeDefined();
		expect(screen.queryByText("Ship on Friday, as version 2 has it.")).toBeNull();
		expect(document.querySelector("[contenteditable]")).toBeNull();
		await waitFor(() => expect(closed).toHaveBeenCalled());
		expect(await screen.findByRole("button", { name: "Version 2 of 2" })).toBeDefined();
		expect(screen.getByText("Ship on Friday, as version 2 has it.")).toBeDefined();
	});

	it("sends a restored phone draft to its original chat after the file is reopened from another chat", async () => {
		const sent = vi
			.spyOn(client.api.files, "requestEdit")
			.mockReturnValue(Effect.succeed({ id: "request", chatId: CHAT_ID } as Message));
		vi.spyOn(client.api.events, "reportTyping").mockReturnValue(Effect.void);
		const fileId = "0199a3a0-0000-7000-8000-0000000000e5";
		const stage = openStage(fileId, {
			chatId: null,
			besideChatId: CHAT_ID,
			lastEditChatId: FEED_ID,
		});
		fireEvent.click(await screen.findByRole("button", { name: "Chat" }));
		const name = `Message ${growthDesk.name} about this file`;
		const composer = await screen.findByRole("textbox", { name });
		composer.textContent = "Shorten the introduction";
		fireEvent.input(composer);
		stage.unmount();
		openStage(fileId, { chatId: null, besideChatId: FEED_ID, lastEditChatId: FEED_ID });
		fireEvent.click(await screen.findByRole("button", { name: "Chat" }));
		expect(screen.getByRole("textbox", { name }).textContent).toBe("Shorten the introduction");
		const send = screen.getByRole("button", { name: "Send message" });
		await waitFor(() => expect(send).toHaveProperty("disabled", false));
		fireEvent.click(send);
		await waitFor(() =>
			expect(sent.mock.calls[0]?.[0].payload).toMatchObject({
				chatId: CHAT_ID,
				instruction: "Shorten the introduction",
			}),
		);
	});

	it.each([null, CHAT_ID])("sends the instruction with its file from chat %s", async (chatId) => {
		stubAttachmentUploads();
		const start = vi
			.spyOn(client.api.files, "startEditChat")
			.mockReturnValue(Effect.succeed({ chatId: CHAT_ID }));
		const send = vi
			.spyOn(client.api.files, "requestEdit")
			.mockReturnValue(Effect.succeed({ id: "request", chatId: CHAT_ID } as Message));
		vi.spyOn(client.events, "chat").mockReturnValue({
			close() {},
			async *[Symbol.asyncIterator]() {
				yield* [];
			},
		});
		vi.spyOn(client.api.events, "reportTyping").mockReturnValue(Effect.void);
		openStage("0199a3a0-0000-7000-8000-0000000000b4", {
			chatId: null,
			lastEditChatId: chatId ?? undefined,
		});
		fireEvent.click(await screen.findByRole("button", { name: "Chat" }));
		const field = screen.getByRole("textbox", {
			name: `Message ${growthDesk.name} about this file`,
		});
		const brief = new File(["Tuesday"], "brief.txt", { type: "text/plain" });
		fireEvent.paste(field, { clipboardData: { files: [brief], types: ["Files"] } });
		expect(await screen.findByRole("button", { name: "Remove brief.txt" })).toBeDefined();
		fireEvent.click(screen.getByRole("button", { name: "Hide chat" }));
		fireEvent.click(screen.getByRole("button", { name: "Chat" }));
		expect(screen.getByRole("button", { name: "Remove brief.txt" })).toBeDefined();
		const composer = screen.getByRole("textbox", {
			name: `Message ${growthDesk.name} about this file`,
		});
		composer.textContent = "Use the brief for slide 2";
		fireEvent.input(composer);
		expect(start).not.toHaveBeenCalled();
		const submit = screen.getByRole("button", { name: "Send message" });
		if (chatId === null) {
			expect(FakeRequest.made).toHaveLength(0);
			fireEvent.click(submit);
			await waitFor(() => expect(start).toHaveBeenCalledOnce());
		} else {
			expect(submit).toHaveProperty("disabled", true);
		}
		await waitFor(() => expect(FakeRequest.made[0]?.url).toContain(`/chats/${CHAT_ID}/files`));
		expect(send).not.toHaveBeenCalled();
		const attachment = { id: FILE_ID, name: brief.name, contentType: brief.type, size: brief.size };
		await act(async () => FakeRequest.made[0]?.answer(201, attachment));
		if (chatId !== null) fireEvent.click(submit);
		await waitFor(() =>
			expect(send.mock.calls[0]?.[0].payload).toMatchObject({
				chatId: CHAT_ID,
				instruction: "Use the brief for slide 2",
				attachments: [FILE_ID],
			}),
		);
		expect(send).toHaveBeenCalledOnce();
	});

	it("waits for the panel's first chat before sending a second request from selected text", async () => {
		const first = Promise.withResolvers<Message>();
		const sent = vi
			.spyOn(client.api.files, "requestEdit")
			.mockReturnValueOnce(Effect.promise(() => first.promise))
			.mockReturnValue(Effect.succeed({ id: "second", chatId: CHAT_ID } as Message));
		vi.spyOn(client.events, "chat").mockReturnValue({
			close() {},
			async *[Symbol.asyncIterator]() {
				yield* [];
			},
		});
		openStage("0199a3a0-0000-7000-8000-0000000000e6", { chatId: null });
		fireEvent.click(await screen.findByRole("button", { name: "Chat" }));
		const composer = screen.getByRole("textbox", {
			name: `Message ${growthDesk.name} about this file`,
		});
		composer.textContent = "Review the plan";
		fireEvent.input(composer);
		fireEvent.click(screen.getByRole("button", { name: "Send message" }));
		await waitFor(() => expect(sent.mock.calls[0]?.[0].payload.chatId).toBeNull());
		const field = await openRequest("Friday", growthDesk);
		fireEvent.change(field, { target: { value: "Move to Monday" } });
		expect(screen.getByRole("button", { name: "Start chat and send" })).toHaveProperty(
			"disabled",
			true,
		);
		fireEvent.keyDown(field, { key: "Enter" });
		expect(sent).toHaveBeenCalledTimes(1);

		await act(async () => first.resolve({ id: "first", chatId: CHAT_ID } as Message));
		fireEvent.click(await screen.findByRole("button", { name: "Send" }));
		await waitFor(() =>
			expect(sent.mock.calls[1]?.[0].payload).toMatchObject({
				chatId: CHAT_ID,
				instruction: "Move to Monday",
			}),
		);
	});

	it("keeps the open editor through a failed refresh and closes it when access is lost", async () => {
		const current = { ...file, id: "0199a3a0-0000-7000-8000-0000000000b6" };
		const get = vi.spyOn(client.api.files, "get").mockReturnValue(Effect.succeed(current));
		const list = vi
			.spyOn(client.api.files, "listInProject")
			.mockReturnValue(Effect.succeed([current]));
		vi.spyOn(client.api.files, "versions").mockReturnValue(Effect.succeed([current.shownVersion]));
		const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		render(
			<TooltipProvider>
				<InRoute queries={queries}>
					<SessionContext
						value={{ member: storyMember, error: undefined, refresh: async () => {} }}
					>
						<FileStage
							owner={{ bot: growthDesk }}
							fileId={current.id}
							version={undefined}
							onVersionChange={() => {}}
							onClose={() => {}}
						/>
					</SessionContext>
				</InRoute>
			</TooltipProvider>,
		);
		const editor = editorOf(await screen.findByText("Ship on Friday."));
		get.mockReturnValue(Effect.die(new Error("Offline")));
		list.mockReturnValue(Effect.die(new Error("Offline")));
		await act(() => queries.invalidateQueries({ queryKey: ["files"] }));
		expect(queries.getQueryState(filesKey(growthDesk.defaultProjectId))?.status).toBe("error");
		expect(queries.getQueryState(fileKey(current.id))?.status).toBe("error");
		expect(editorOf(screen.getByText("Ship on Friday."))).toBe(editor);
		get.mockReturnValue(Effect.fail(new NotFound({ message: userText`File unavailable` })));
		await act(() => queries.invalidateQueries({ queryKey: fileKey(current.id) }));
		expect(await screen.findByText("No such file here")).toBeDefined();
		expect(editor.isDestroyed).toBe(true);
	});
});

describe("asking a bot for an edit from inside the document", () => {
	let sent: MockInstance<typeof client.api.files.requestEdit>;
	beforeEach(() => {
		sent = vi.spyOn(client.api.files, "requestEdit").mockImplementation(({ params, payload }) =>
			Effect.promise(async () => {
				const recorded = new Promise((resolve) => api.once("message", resolve));
				api.send({
					fileId: params.fileId,
					ask: "record request",
					messageId: MESSAGE_ID,
					instruction: payload.instruction,
				});
				await recorded;
				return { id: MESSAGE_ID, chatId: payload.chatId ?? CHAT_ID } as Message;
			}),
		);
	});
	const MESSAGE_ID = "0199a3a0-0000-7000-8000-0000000000e1";

	/** The one message sent, as the API was asked to post it. */
	function sentRequest() {
		expect(sent).toHaveBeenCalledTimes(1);
		const [request] = sent.mock.calls[0] ?? [];
		if (!request) throw new Error("No message was sent");
		return request;
	}

	async function askAbout(words: string, bot: AskedBot, instruction: string) {
		const field = await openRequest(words, bot);
		fireEvent.change(field, { target: { value: instruction } });
		fireEvent.keyDown(field, { key: "Enter" });
	}

	it("sends the instruction and an explicit recipient together and displays the shared request", async () => {
		const fileIdAsked = "0199a3a0-0000-7000-8000-0000000000a1";
		const planner: AskedBot = {
			id: PLANNER_ID,
			name: "Planner",
			handle: "planner",
			chatId: FEED_ID,
		};
		const opened = await editing(fileIdAsked, planner);

		await askAbout("Friday", planner, "Make it Monday");

		expect(await screen.findByRole("group", { name: "Planner is working" })).toBeDefined();
		const { params, payload } = sentRequest();
		expect(params.fileId).toBe(fileIdAsked);
		expect(payload).toMatchObject({
			chatId: FEED_ID,
			botId: PLANNER_ID,
			instruction: "Make it Monday",
		});
		expect(payload.message).toBe(
			[
				`@planner Please edit the document "Launch plan" (file ${fileIdAsked}).`,
				'Where: under the heading "Launch plan".',
				"The text I selected:\n\n> Friday",
				"The paragraph it is in:\n\n> Ship on Friday.",
				"What to change: Make it Monday",
				"Make the change with file_edit. It will be shown to me in the document as a suggestion to accept or undo.",
			].join("\n\n"),
		);
		opened.unmount();
		await editing(fileIdAsked, planner);
		const restored = await screen.findByRole("group", { name: "Planner is working" });
		fireEvent.click(within(restored).getByRole("button", { name: "Stop waiting" }));
		await waitFor(async () =>
			expect(await answerTo(fileIdAsked, "edit requests")).toMatchObject({
				requests: { [MESSAGE_ID]: { answered: true } },
			}),
		);
	});

	it("keeps incidental mentions in selected text and addresses only the chosen bot", async () => {
		const fileId = "0199a3a0-0000-7000-8000-0000000000a6";
		const planner = { id: PLANNER_ID, name: "Planner", handle: "planner", chatId: CHAT_ID };
		await editing(fileId, planner);
		const editor = editorOf(screen.getByText("Ship on Friday."));
		editor.commands.setContent("<p>Ask @reviewer about Friday.</p>");
		await askAbout("@reviewer", planner, "Change the name");
		await screen.findByRole("group", { name: "Planner is working" });
		expect(sentRequest().payload).toMatchObject({
			botId: PLANNER_ID,
			message: expect.stringContaining("> @reviewer"),
		});
	});

	it("chooses the destination chat when sending an edit request from a project file", async () => {
		const bot = {
			id: PLANNER_ID,
			name: "Planner",
			handle: undefined,
			projectName: "Marketing",
			chatId: null,
			onPosted: vi.fn(),
			chats: [
				listedChat({ ...storyChatFor(growthDesk), id: CHAT_ID, title: "Planning" }),
				listedChat({ ...storyChatFor(growthDesk), id: FEED_ID, title: "Release" }),
			],
		};
		await editing("0199a3a0-0000-7000-8000-0000000000bc", bot);
		expect(screen.queryByRole("combobox", { name: "Post in" })).toBeNull();
		const field = await openRequest("Friday", bot);
		fireEvent.change(field, { target: { value: "Move to Monday" } });
		fireEvent.change(screen.getByRole("combobox", { name: "Post in" }), {
			target: { value: FEED_ID },
		});
		fireEvent.keyDown(field, { key: "Enter" });
		await screen.findByRole("group", { name: "Planner is working" });
		expect(sentRequest().payload).toMatchObject({
			chatId: FEED_ID,
			botId: PLANNER_ID,
			instruction: "Move to Monday",
		});
	});

	it("starts a chat on send and keeps the project file open for the suggestion", async () => {
		const bot = {
			id: PLANNER_ID,
			name: "Planner",
			handle: undefined,
			projectName: "Marketing",
			chats: [],
			chatId: null,
			onPosted: vi.fn(),
		};
		await editing("0199a3a0-0000-7000-8000-0000000000bd", bot);
		const field = await openRequest("Friday", bot);
		expect(screen.getByText("Sending starts a chat in Marketing.")).toBeDefined();
		expect(sent).not.toHaveBeenCalled();
		fireEvent.change(field, { target: { value: "Move to Monday" } });
		fireEvent.click(screen.getByRole("button", { name: "Start chat and send" }));
		await screen.findByRole("group", { name: "Planner is working" });
		expect(sentRequest().payload).toMatchObject({
			chatId: null,
			botId: PLANNER_ID,
			instruction: "Move to Monday",
		});
		await waitFor(() => expect(bot.onPosted).toHaveBeenCalledOnce());
	});

	it("omits oversized surrounding context and refuses an oversized selection before sending", async () => {
		const fileId = "0199a3a0-0000-7000-8000-0000000000a7";
		const planner = { id: PLANNER_ID, name: "Planner", handle: "planner", chatId: CHAT_ID };
		await editing(fileId, planner);
		const editor = editorOf(screen.getByText("Ship on Friday."));
		const long = "x".repeat(MESSAGE_MAX_LENGTH);
		editor.commands.setContent(`<p>Friday ${long}</p>`);
		await askAbout(long, planner, "Rewrite");
		expect(await screen.findByRole("alert")).toHaveProperty(
			"textContent",
			expect.stringContaining("Shorten your selection or instruction"),
		);
		expect(sent).not.toHaveBeenCalled();
		fireEvent.keyDown(screen.getByRole("textbox", { name: "What Planner should change" }), {
			key: "Escape",
		});
		await askAbout("Friday", planner, "Rewrite");
		await screen.findByRole("group", { name: "Planner is working" });
		expect(sentRequest().payload.message).toContain("> Friday");
		expect(sentRequest().payload.message.length).toBeLessThanOrEqual(MESSAGE_MAX_LENGTH);
	});

	it("mentions nobody when the bot that answers is the one the chat's floor picks", async () => {
		const fileIdAsked = "0199a3a0-0000-7000-8000-0000000000a2";
		const lead: AskedBot = {
			id: growthDesk.id,
			name: "Growth Desk",
			handle: undefined,
			chatId: CHAT_ID,
		};
		await editing(fileIdAsked, lead);

		await askAbout("Friday", lead, "Make it Monday");

		await waitFor(() => expect(sent).toHaveBeenCalledOnce());
		const { params, payload } = sentRequest();
		expect(params.fileId).toBe(fileIdAsked);
		expect(payload).toMatchObject({ chatId: CHAT_ID, botId: growthDesk.id });
		expect(payload.message).toMatch(/^Please edit the document "Launch plan"/);
	});

	it("keeps a newer draft open when an earlier submission fails", async () => {
		const result = Promise.withResolvers<Message>();
		sent.mockImplementationOnce(() => Effect.promise(() => result.promise));
		const planner = { id: PLANNER_ID, name: "Planner", handle: "planner", chatId: CHAT_ID };
		await editing("0199a3a0-0000-7000-8000-0000000000a5", planner);
		await askAbout("Friday", planner, "Make it Monday");
		const field = await openRequest("Ship", planner);
		fireEvent.change(field, { target: { value: "Use a stronger verb" } });
		result.reject(new Error("Response lost"));
		await screen.findByRole("button", { name: "Retry" });
		expect(screen.getByRole("textbox", { name: "What Planner should change" })).toHaveProperty(
			"value",
			"Use a stronger verb",
		);
	});
	it("retries a lost response with the original key and payload", async () => {
		const fileIdAsked = "0199a3a0-0000-7000-8000-0000000000a3";
		const record = sent.getMockImplementation();
		if (!record) throw new Error("Missing edit request handler");
		sent.mockImplementationOnce((request) =>
			record(request).pipe(Effect.andThen(Effect.die("Response lost"))),
		);
		const planner: AskedBot = {
			id: PLANNER_ID,
			name: "Planner",
			handle: "planner",
			chatId: CHAT_ID,
		};
		await editing(fileIdAsked, planner);

		await askAbout("Friday", planner, "Make it Monday");

		await screen.findByRole("alert");
		expect(screen.getByText("Make it Monday")).toBeDefined();
		expect(await answerTo(fileIdAsked, "edit requests")).toMatchObject({
			requests: { [MESSAGE_ID]: { answered: false } },
		});
		fireEvent.click(screen.getByRole("button", { name: "Retry" }));
		await screen.findByRole("group", { name: "Planner is working" });
		await waitFor(() => expect(screen.queryByRole("button", { name: "Retry" })).toBeNull());
		expect(sent.mock.calls).toHaveLength(2);
		expect(sent.mock.calls[1]).toEqual(sent.mock.calls[0]);
	});
});

describe("who an edit request goes to", () => {
	const lead = { id: growthDesk.id, name: "Growth Desk" };
	const maker = { botId: "0199a3a0-0000-7000-8000-0000000001b1", name: "Planner" };

	function askedBot(details: ChatDetails, madeBy: typeof maker | null) {
		vi.spyOn(client.api.chats, "get").mockReturnValue(Effect.succeed(details));
		const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		const wrapper = ({ children }: { children: ReactNode }) => (
			<QueryClientProvider client={queries}>{children}</QueryClientProvider>
		);
		return renderHook(() => useAskedBot({ chatId: CHAT_ID, madeBy, leadBot: lead }), { wrapper });
	}

	it("is the bot that made the file, mentioned, in the chat it was made in", async () => {
		const { result } = askedBot(chatDetails({ rootChatId: CHAT_ID, botIds: [maker.botId] }), maker);

		await waitFor(() =>
			expect(result.current).toEqual({
				id: PLANNER_ID,
				name: "Planner",
				handle: "planner",
				chatId: CHAT_ID,
			}),
		);
	});

	it("is posted in the automation's feed for a file made in one of its runs", async () => {
		const { result } = askedBot(chatDetails({ rootChatId: FEED_ID, botIds: [maker.botId] }), maker);

		await waitFor(() => expect(result.current?.chatId).toBe(FEED_ID));
	});

	it("is the lead bot, mentioning nobody, once the bot that made the file is gone from the project", async () => {
		const { result } = askedBot(chatDetails({ rootChatId: CHAT_ID, botIds: [] }), maker);

		await waitFor(() =>
			expect(result.current).toEqual({
				id: growthDesk.id,
				name: "Growth Desk",
				handle: undefined,
				chatId: CHAT_ID,
			}),
		);
	});

	it("is the lead bot, mentioning nobody, once the bot that made the file is deleted", async () => {
		const { result } = askedBot(chatDetails({ rootChatId: CHAT_ID, botIds: [maker.botId] }), null);

		await waitFor(() =>
			expect(result.current).toEqual({
				id: growthDesk.id,
				name: "Growth Desk",
				handle: undefined,
				chatId: CHAT_ID,
			}),
		);
	});
});

/** A chat as the API reads it, in the project of `botIds`' bots, its root `rootChatId`. */
function chatDetails({
	rootChatId,
	botIds,
}: {
	rootChatId: string;
	botIds: string[];
}): ChatDetails {
	const at = "2026-09-18T08:00:00.000Z";
	return {
		chat: {
			id: CHAT_ID,
			workspaceId: "0199a3a0-0000-7000-8000-000000000001",
			projectId: "0199a3a0-0000-7000-8000-0000000000b1",
			botId: null,
			rootChatId,
			kind: "project_chat",
			title: "Launch",
			working: false,
			resolvedAt: null,
			createdAt: at,
			updatedAt: at,
		},
		automationRun: null,
		participants: [],
		projectBots: botIds.map((id) => ({
			kind: "bot",
			id,
			name: "Planner",
			handle: "planner",
			color: "green",
			eyes: "pill",
			shape: "circle",
		})),
		membersReachingProject: [],
		messages: [],
		olderMessagesCursor: null,
		queuedSince: null,
		reads: [],
	};
}

describe("links in the document", () => {
	const PLAN = "https://example.com/plan?from=doc";
	const LONG =
		"https://example.com/reports/2026/launch/a-long-path-that-goes-on/summary?view=full&section=risks&owner=planner";
	const CHART = "https://example.com/chart";
	/** How every link opens: in a new tab that gets no referrer and no hold on the document's. */
	const NEW_TAB = ["_blank", "noopener,noreferrer"] as const;

	let opened: MockInstance<typeof window.open>;
	beforeEach(() => {
		opened = vi.spyOn(window, "open").mockReturnValue(null);
	});
	afterEach(() => opened.mockRestore());

	/** The editor on `fileId`'s document once a bot has written links into it, with the first link's words. */
	async function editingLinks(fileId: string) {
		await editing(fileId);
		const markdown = [
			"# Launch plan",
			`Read [the plan](${PLAN}) first, and [the long one](${LONG}).`,
			`[![The launch chart](/api/files/${fileId}/images/${"c".repeat(64)})](${CHART})`,
			"Go to [settings](/settings), or [run it](javascript:alert(1)).",
		].join("\n\n");
		api.send({ fileId, ask: "rewrite", markdown });
		return await screen.findByText("the plan");
	}

	/** Puts the caret inside `words`, as a click there or the arrow keys would. */
	function caretIn(words: string): Editor {
		const editor = editorOf(screen.getByText(words));
		editor.commands.focus(positionOf(editor, words) + 2);
		return editor;
	}

	/** The menu for the link the caret is in. */
	const linkMenu = () => screen.findByRole("toolbar", { name: "Link" });

	/** The editor on a document holding links that can't be edited here, as when it holds content this tab can't show. */
	async function readingLinks(fileId: string) {
		const link = await editingLinks(fileId);
		api.send({ fileId, ask: "unknown block" });
		await screen.findByRole("alert");
		return link;
	}

	/** Asserts the dialog asks before `address` opens, showing the whole of it, and that nothing opened. */
	async function asksBefore(address: string) {
		const asking = await screen.findByRole("dialog", { name: "Open external link?" });
		expect(within(asking).getByText(address)).toBeDefined();
		const open = within(asking).getByRole("link", { name: "Open link" });
		expect([
			open.getAttribute("href"),
			open.getAttribute("target"),
			open.getAttribute("rel"),
		]).toEqual([address, "_blank", "noreferrer"]);
		expect(opened).not.toHaveBeenCalled();
	}

	it("places the caret on a plain click on a link's words, opening nothing and asking nothing", async () => {
		const link = await editingLinks("0199a3a0-0000-7000-8000-00000000000a");
		const words = link.firstChild as Text;

		// The browser puts the caret where the press was, then the click arrives.
		window.getSelection()?.collapse(words, 3);
		const followed = fireEvent.click(link, { detail: 1 });

		expect(followed).toBe(false);
		const caret = window.getSelection();
		expect([caret?.anchorNode, caret?.anchorOffset, caret?.isCollapsed]).toEqual([words, 3, true]);
		expect(opened).not.toHaveBeenCalled();
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("opens nothing on a Ctrl, Cmd or middle click on a link, a link into the app or a linked image, and stops the browser following it", async () => {
		await editingLinks("0199a3a0-0000-7000-8000-00000000000b");
		const links = [
			screen.getByText("the plan"),
			screen.getByText("settings"),
			screen.getByRole("img", { name: "The launch chart" }),
		];

		const followed = links.flatMap((link) => [
			fireEvent.click(link, { ctrlKey: true }),
			fireEvent.click(link, { metaKey: true }),
			fireEvent(link, new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1 })),
		]);

		expect(followed).toEqual(new Array(9).fill(false));
		expect(opened).not.toHaveBeenCalled();
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("opens nothing for a link to an address a text link may not go to, whose menu can't open it", async () => {
		await editingLinks("0199a3a0-0000-7000-8000-00000000000d");

		const followed = fireEvent.click(screen.getByText("run it"), { ctrlKey: true });
		caretIn("run it");

		expect(followed).toBe(false);
		const open = within(await linkMenu()).getByRole("button", { name: "Open link (Alt + Enter)" });
		expect(open).toHaveProperty("disabled", true);
		expect(opened).not.toHaveBeenCalled();
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("leaves a Shift or Alt click on a link's words to the editor, neither asking nor opening", async () => {
		const link = await editingLinks("0199a3a0-0000-7000-8000-00000000000e");
		const words = link.firstChild as Text;

		for (const modifier of [{ shiftKey: true }, { altKey: true }]) {
			// The selection a Shift click extends into the link, which the click leaves as it is.
			window.getSelection()?.setBaseAndExtent(words, 0, words, 4);
			const followed = fireEvent.click(link, { ...modifier, detail: 1 });

			expect(followed).toBe(false);
			expect(window.getSelection()?.toString()).toBe("the ");
		}
		expect(opened).not.toHaveBeenCalled();
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("shows the menu for the link the caret is in, with its address, which opens it at once", async () => {
		await editingLinks("0199a3a0-0000-7000-8000-000000000010");

		caretIn("the plan");
		const menu = await linkMenu();

		expect(menu.textContent).toContain(PLAN);
		fireEvent.click(within(menu).getByRole("button", { name: "Open link (Alt + Enter)" }));
		expect(opened.mock.calls).toEqual([[PLAN, ...NEW_TAB]]);
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("opens the link whose menu shows on Alt and Enter, and nothing once the caret has left it", async () => {
		await editingLinks("0199a3a0-0000-7000-8000-00000000000c");
		const editor = caretIn("the plan");
		await linkMenu();

		const leftToTheEditor = fireEvent.keyDown(editor.view.dom, { key: "Enter", altKey: true });

		expect(leftToTheEditor).toBe(false);
		expect(opened.mock.calls).toEqual([[PLAN, ...NEW_TAB]]);
		expect(screen.queryByRole("dialog")).toBeNull();

		editor.commands.focus("start");
		await waitFor(() => expect(screen.queryByRole("toolbar", { name: "Link" })).toBeNull());
		fireEvent.keyDown(editor.view.dom, { key: "Enter", altKey: true });

		expect(opened).toHaveBeenCalledTimes(1);
	});

	it("keeps a long address's host whole in the menu, cutting only what follows it", async () => {
		await editingLinks("0199a3a0-0000-7000-8000-000000000011");

		caretIn("the long one");
		const menu = await linkMenu();

		const host = within(menu).getByText("https://example.com");
		const rest = within(menu).getByText(LONG.slice("https://example.com".length));
		expect([host.className.includes("shrink-0"), rest.className.includes("truncate")]).toEqual([
			true,
			true,
		]);
	});

	it("copies the link's address from its menu", async () => {
		const writeText = vi.fn().mockResolvedValue(undefined);
		Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
		try {
			await editingLinks("0199a3a0-0000-7000-8000-000000000012");

			caretIn("the plan");
			fireEvent.click(within(await linkMenu()).getByRole("button", { name: "Copy link" }));

			expect(await screen.findByRole("button", { name: "Copied" })).toBeDefined();
			expect(writeText).toHaveBeenCalledWith(PLAN);
		} finally {
			Reflect.deleteProperty(navigator, "clipboard");
		}
	});

	it("changes the link's address from its menu, for everyone in the document", async () => {
		const fileId = "0199a3a0-0000-7000-8000-000000000013";
		await editingLinks(fileId);

		caretIn("the plan");
		fireEvent.click(within(await linkMenu()).getByRole("button", { name: "Edit link" }));
		const field = await screen.findByRole("textbox", { name: "Link address" });
		expect(field).toHaveProperty("value", PLAN);
		fireEvent.change(field, { target: { value: "example.com/new-plan" } });
		fireEvent.submit(field.closest("form") as HTMLFormElement);

		await waitFor(async () =>
			expect(await markdownOf(fileId)).toContain("[the plan](https://example.com/new-plan) first"),
		);
	});

	it("takes the link off its words from its menu, keeping the words", async () => {
		const fileId = "0199a3a0-0000-7000-8000-000000000014";
		await editingLinks(fileId);

		caretIn("the plan");
		fireEvent.click(within(await linkMenu()).getByRole("button", { name: "Remove link" }));

		await waitFor(() =>
			expect(screen.getByText("the plan", { exact: false }).closest("a")).toBeNull(),
		);
		await waitFor(async () => expect(await markdownOf(fileId)).toContain("Read the plan first"));
	});

	it("shows the menu for a selected linked image, which opens its link", async () => {
		await editingLinks("0199a3a0-0000-7000-8000-000000000015");
		const editor = editorOf(screen.getByRole("img", { name: "The launch chart" }));
		let image = -1;
		editor.state.doc.descendants((node, position) => {
			if (node.type.name === "image") image = position;
		});

		editor.chain().focus().setNodeSelection(image).run();
		const menu = await linkMenu();

		expect(menu.textContent).toContain(CHART);
		fireEvent.click(within(menu).getByRole("button", { name: "Open link (Alt + Enter)" }));
		expect(opened.mock.calls).toEqual([[CHART, ...NEW_TAB]]);
	});

	it("shows no link menu for words selected inside a link, where the menu for selected text shows", async () => {
		await editingLinks("0199a3a0-0000-7000-8000-000000000016");
		const editor = editorOf(screen.getByText("the plan"));
		const start = positionOf(editor, "the plan");

		editor
			.chain()
			.focus()
			.setTextSelection({ from: start + 1, to: start + 6 })
			.run();

		expect(await screen.findByRole("toolbar", { name: "Selected text" })).toBeDefined();
		expect(screen.queryByRole("toolbar", { name: "Link" })).toBeNull();
	});

	it("asks before a plain click opens a link off the app where the document can't be edited", async () => {
		const link = await readingLinks("0199a3a0-0000-7000-8000-000000000017");

		const followed = fireEvent.click(link);

		expect(followed).toBe(false);
		await asksBefore(PLAN);
	});

	it("neither asks nor opens where the document can't be edited when the reader drags to select a link's words", async () => {
		const link = await readingLinks("0199a3a0-0000-7000-8000-000000000018");
		const words = link.firstChild as Text;

		// A press on the link, a drag along it and a release on it leave part of its words selected, then click.
		window.getSelection()?.setBaseAndExtent(words, 1, words, 6);
		const followed = fireEvent.click(link, { detail: 1 });

		expect(followed).toBe(false);
		expect(opened).not.toHaveBeenCalled();
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("asks where the document can't be edited on a click with no press of its own, with the link's words selected", async () => {
		const link = await readingLinks("0199a3a0-0000-7000-8000-000000000019");
		const words = link.firstChild as Text;
		window.getSelection()?.setBaseAndExtent(words, 0, words, 8);

		// Enter on the focused link, a screen reader or voice control clicks it with no press, and no count of presses.
		fireEvent.click(link, { detail: 0 });

		await asksBefore(PLAN);
	});
});

describe("importing a Word file", () => {
	/** The address the document keeps an image of `fileId`'s by, as a pattern. */
	const keptBy = (fileId: string) => `/api/files/${fileId}/images/[0-9a-f]{64}`;

	it("brings in everything the document holds, keeping the image, and leaves out the rest", async () => {
		const fileId = "0199a3a0-0000-7000-8000-000000000004";
		const editor = await editing(fileId);

		await editor.importWord(await wordImportTestFile());

		expect(screen.getByRole("heading", { level: 1, name: "Word import test" })).toBeDefined();
		expect(
			screen.getByRole("heading", { level: 3, name: "2.1.1 A third-level heading" }),
		).toBeDefined();
		const table = screen.getByRole("table");
		expect(
			within(table)
				.getAllByRole("columnheader")
				.map((cell) => cell.textContent),
		).toEqual(["Milestone", "Owner", "Date"]);
		expect(within(table).getByRole("cell", { name: "Marco" })).toBeDefined();
		// Kept by the API, and loaded from the API wherever it is, under the address the document keeps.
		const image = screen.getByRole("img", { name: "A plain blue rectangle" });
		const kept = keptBy(fileId);
		expect(image.getAttribute("data-address")).toMatch(new RegExp(`^${kept}$`));
		expect(image.getAttribute("src")).toMatch(new RegExp(`^${origin}${kept}$`));
		expect(
			screen.getByRole("img", { name: "A one-pixel GIF" }).getAttribute("data-address"),
		).toMatch(new RegExp(`^${kept}$`));
		expect(
			screen.getByText("Ship the smallest thing that teaches you something.").closest("blockquote"),
		).not.toBeNull();
		expect(screen.queryByText(/PAGE HEADER|PAGE FOOTER/)).toBeNull();
		expect(screen.queryByRole("alert")).toBeNull();

		const markdown = await markdownOf(fileId);
		for (const written of [
			"# Word import test",
			"## 2.1 A second-level heading",
			"<u>underlined</u>",
			"~~struck through~~",
			"<mark>highlighted text</mark>",
			"x<sup>2</sup> and H<sub>2</sub>O",
			"[the launch plan](https://example.com/launch-plan)",
			"“curly quotes”, an en dash (2024–2026), an ellipsis… and accents (café, naïve, Zürich)",
			"- Second bullet\n  - Nested under the second",
			"2. Review it\n   1. With legal",
			"> Ship the smallest thing that teaches you something.",
			"| Private beta",
			`![A plain blue rectangle](/api/files/${fileId}/images/`,
			`![A one-pixel GIF](/api/files/${fileId}/images/`,
			"Run `bun run dev` to start the app.",
			'```\nfunction greet(name) {\n  if (name && name.length < 40) return "<b>" + name;\n}\n```',
			// The horizontal line Word draws, the line three typed hyphens make, and the page break.
			"A right-aligned paragraph.\n\n---\n\n---\n\n---\n\n# 9. After the page break",
		]) {
			expect(markdown).toContain(written);
		}
		expect(markdown).toContain("Formatting the editor has no mark for: red text,");
		expect(markdown).not.toMatch(/PAGE HEADER|PAGE FOOTER|data:image/);
	});

	it("brings a linked image, and its link, to everyone else in the document", async () => {
		const fileId = "0199a3a0-0000-7000-8000-000000000009";
		const editor = await editing(fileId);
		const linkAround = (image: HTMLElement) => image.closest("a")?.getAttribute("href");

		await editor.importWord(await wordImportTestFile());

		expect(linkAround(screen.getByRole("img", { name: "A linked image" }))).toBe(LINKED_IMAGE_LINK);
		const someoneElse = renderEditor({
			fileId,
			as: { id: "0199a3a0-0000-7000-8000-0000000000fa", name: "Kim", email: "kim@example.com" },
		});
		const received = await within(someoneElse.container).findByRole("img", {
			name: "A linked image",
		});
		expect(linkAround(received)).toBe(LINKED_IMAGE_LINK);
		expect(await markdownOf(fileId)).toMatch(
			new RegExp(
				`\\[!\\[A linked image\\]\\(${keptBy(fileId)}\\)\\]\\(${LINKED_IMAGE_LINK.replaceAll(".", "\\.")}\\)`,
			),
		);
	});

	it("says so when it leaves out an image of a kind the document doesn't show", async () => {
		const fileId = "0199a3a0-0000-7000-8000-000000000006";
		const editor = await editing(fileId);

		await editor.importWord(await wordImportTestFile({ image: "bmp" }));

		expect(screen.getByRole("heading", { level: 1, name: "Word import test" })).toBeDefined();
		expect(screen.queryByRole("img", { name: "A plain blue rectangle" })).toBeNull();
		expect((await screen.findByRole("alert")).textContent).toContain(
			"1 image in the Word file was left out.",
		);
	});

	it("keeps an image as the kind its bytes are, whatever the file says it is", async () => {
		const fileId = "0199a3a0-0000-7000-8000-000000000008";
		const editor = await editing(fileId);

		// The stand-in API, as the API does, refuses an image sent as a kind its bytes aren't.
		await editor.importWord(await wordImportTestFile({ image: "gif called png" }));

		const image = screen.getByRole("img", { name: "A plain blue rectangle" });
		expect(image.getAttribute("data-address")).toMatch(new RegExp(`^${keptBy(fileId)}$`));
		expect(screen.queryByRole("alert")).toBeNull();
	});

	it("changes nothing, and says so, when the file isn't one it can read", async () => {
		const fileId = "0199a3a0-0000-7000-8000-000000000007";
		const editor = await editing(fileId);

		await editor.importWord(new File(["not a Word file"], "notes.docx"));

		expect((await screen.findByRole("alert")).textContent).toContain(
			"The Word file wasn't imported, so the document is as it was. It couldn't be read as a Word document.",
		);
		expect(screen.getByText("Ship on Friday.")).toBeDefined();
	});

	it("changes nothing, and says why, when an image it would keep can't be kept", async () => {
		const editor = await editing(UNREACHABLE_FILE_ID);

		await editor.importWord(await wordImportTestFile());

		expect((await screen.findByRole("alert")).textContent).toContain(
			"The Word file wasn't imported, so the document is as it was.",
		);
		expect(screen.getByText("Ship on Friday.")).toBeDefined();
		expect(screen.queryByRole("heading", { name: "Word import test" })).toBeNull();
		expect((await markdownOf(UNREACHABLE_FILE_ID)).trim()).toBe("# Launch plan\n\nShip on Friday.");
	});
});
