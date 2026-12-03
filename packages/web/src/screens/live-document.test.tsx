import { once } from "node:events";
import { HocuspocusProvider } from "@hocuspocus/provider";
import { MAX_FILE_CONTENT_CHARACTERS, type WrittenFile } from "@sugabots/contracts";
import { fileImageAddress, fileImageIds, NotFound } from "@sugabots/contracts/http";
import {
	LIVE_DOCUMENT_CONTENT,
	SUGGESTED_DELETION,
	SUGGESTED_INSERTION,
	suggestionId,
} from "@sugabots/contracts/live-document";
import { userText } from "@sugabots/errors";
import { QueryClient } from "@tanstack/react-query";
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
import { fileKey, filesKey } from "@/lib/files.ts";
import { InRoute } from "@/lib/route.test-support.tsx";
import { SessionContext } from "@/lib/session.ts";
import { growthDesk } from "@/shell/story-fixtures.test-support.ts";
import { storyMember, storyWorkspace } from "@/story-app.test-support.tsx";
import { TooltipProvider } from "@/ui/tooltip.tsx";
import { FileStage } from "./Files.tsx";
import { LiveDeck } from "./LiveDeck.tsx";
import { LiveDocument } from "./LiveDocument.tsx";
import { LiveFileStage } from "./LiveFileStage.tsx";
import { type Editing, useJoinedDocument } from "./live-editor.tsx";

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

const FILE_ID = "0199a3a0-0000-7000-8000-000000000002";
/** A document the stand-in API refuses to let the member edit (see the stand-in). */
const FORBIDDEN_FILE_ID = "0199a3a0-0000-7000-8000-0000000000f0";
/** Files the stand-in API holds as decks (see the stand-in); it holds every other as a markdown file. */
const DECK_ID = "0199a3a0-0000-7000-8000-0000000000d1";
const DECK_OPENED_AS_DOCUMENT_ID = "0199a3a0-0000-7000-8000-0000000000d2";

const CHAT_ID = "0199a3a0-0000-7000-8000-0000000000c1";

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
}: {
	fileId: string;
	title?: string;
	as?: Editing;
}) {
	const joined = useJoinedDocument({ id: fileId, kind: "markdown" }, as.id, ignore);
	if (joined?.state !== "open") return null;
	return (
		<LiveDocument
			joined={joined}
			title={title}
			as={as}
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

async function editing(fileId: string) {
	const view = renderEditor({ fileId });
	expect(await screen.findByRole("heading", { name: "Launch plan" })).toBeDefined();
	return view;
}

/** What the stand-in API's copy of the document holds, as markdown: what reached everyone else. */
async function markdownOf(fileId: string) {
	const held = new Promise<{ markdown: string }>((resolve) => api.once("message", resolve));
	api.send({ fileId, ask: "markdown" });
	return (await held).markdown;
}

/** What the stand-in API answers when asked `ask` about `fileId` (see the stand-in). */
async function answerTo(
	fileId: string,
	ask: "count blocks" | "count refusals" | "refuse next edit for size",
) {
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
		renderEditor({ fileId: FILE_ID });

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
				useJoinedDocument({ id, kind: "markdown" }, SAM.id, ignore);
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
		renderEditor({ fileId });
		expect(await screen.findByRole("heading", { name: "Launch plan" })).toBeDefined();

		// Somebody on a newer version of the app adds a block this editor has no node for.
		api.send({ fileId, ask: "unknown block" });

		expect(await screen.findByRole("alert")).toHaveProperty(
			"textContent",
			expect.stringContaining("Reload to get the latest editor"),
		);
		expect(screen.getByLabelText("Launch plan").getAttribute("contenteditable")).toBe("false");
		// The heading, the paragraph and the block from elsewhere are all still in the document.
		expect(await answerTo(fileId, "count blocks")).toEqual({ blocks: 3 });
	});

	it("stops and says to reload, joining no more, when the API refuses it as built for another kind of file", async () => {
		const { result } = renderHook(() =>
			useJoinedDocument({ id: DECK_OPENED_AS_DOCUMENT_ID, kind: "markdown" }, SAM.id, ignore),
		);
		await waitFor(() => expect(result.current?.state).toBe("refused"));
		expect(result.current?.provider.configuration.websocketProvider.shouldConnect).toBe(false);
		expect(await answerTo(DECK_OPENED_AS_DOCUMENT_ID, "count refusals")).toEqual({ refusals: 1 });
	});
});

const ignore = () => {};

/** The editor on `fileId`'s deck, as the stage holds it once it has joined the deck's live document. */
function LiveDeckOn({ fileId }: { fileId: string }) {
	const joined = useJoinedDocument({ id: fileId, kind: "slides" }, SAM.id, ignore);
	if (joined?.state !== "open") return null;
	return (
		<LiveDeck
			joined={joined}
			title="Launch review"
			as={SAM}
			onPresent={ignore}
			presenceSlot={document.body}
			statusSlot={null}
		/>
	);
}

describe("a deck being edited live", () => {
	it("explains why a slide cannot be moved in Suggesting and still offers a suggested deletion", async () => {
		render(
			<TooltipProvider>
				<LiveDeckOn fileId={DECK_ID} />
			</TooltipProvider>,
		);
		fireEvent.click(await screen.findByRole("button", { name: "Editing" }));
		fireEvent.click(await screen.findByRole("menuitem", { name: /^Suggesting/ }));
		fireEvent.click(screen.getByRole("button", { name: "More for slide 1" }));

		const menu = await screen.findByRole("menu", {
			description: "Switch to Editing to move slides.",
		});
		expect(
			within(menu).getByRole("menuitem", { name: "Move down" }).getAttribute("aria-disabled"),
		).toBe("true");
		expect(
			within(menu).getByRole("menuitem", { name: "Delete slide" }).hasAttribute("aria-disabled"),
		).toBe(false);
	});

	it("keeps an open thumbnail menu with its slide when another member inserts a slide before it", async () => {
		const fileId = "0199a3a0-0000-7000-8000-0000000000d0";
		const { result } = renderHook(() =>
			useJoinedDocument({ id: fileId, kind: "slides" }, "kim", ignore),
		);
		render(
			<TooltipProvider>
				<LiveDeckOn fileId={fileId} />
			</TooltipProvider>,
		);
		const strip = within(await screen.findByRole("navigation", { name: "Slides" }));
		fireEvent.click(await strip.findByRole("button", { name: "More for slide 2" }));
		await screen.findByRole("menuitem", { name: "Delete slide" });

		await waitFor(() => expect(result.current?.state).toBe("open"));
		const slides = result.current?.provider.document.getXmlFragment(LIVE_DOCUMENT_CONTENT);
		const first = slides?.get(0);
		if (!slides || !(first instanceof XmlElement)) throw new Error("No slide to copy");
		act(() => slides.insert(0, [first.clone()]));
		await strip.findByRole("button", { name: "Slide 3: Goals" });
		fireEvent.click(screen.getByRole("menuitem", { name: "Delete slide" }));

		await waitFor(() => expect(strip.queryByRole("button", { name: /: Goals$/ })).toBeNull());
		expect(strip.getAllByRole("button", { name: /: Launch review$/ })).toHaveLength(2);

		fireEvent.click(strip.getByRole("button", { name: "More for slide 2" }));
		await screen.findByRole("menuitem", { name: "Delete slide" });
		await waitFor(() => expect(slides.length).toBe(2));
		act(() => slides.delete(1, 1));
		await waitFor(() =>
			expect(screen.queryByRole("menuitem", { name: "Delete slide" })).toBeNull(),
		);
		expect(strip.getByRole("button", { name: "Slide 1: Launch review" })).toBeDefined();
	});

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
	});

	function openStage(fileId: string, queries?: QueryClient) {
		return render(
			<TooltipProvider>
				<InRoute queries={queries}>
					<SessionContext
						value={{ member: storyMember, error: undefined, refresh: async () => {} }}
					>
						<LiveFileStage
							owner={{ bot: growthDesk }}
							file={{ ...file, id: fileId }}
							as={SAM}
							versions={[file.shownVersion]}
							now={new Date(at)}
							onVersionChange={() => {}}
							onClose={() => {}}
							deletion={undefined}
						/>
					</SessionContext>
				</InRoute>
			</TooltipProvider>,
		);
	}

	/** Captures the file the browser would download when the member chooses an action. */
	async function downloadedFrom(choose: () => void | Promise<void>) {
		const makeUrl = vi.fn((_blob: Blob) => "blob:export");
		const browserUrl = URL;
		vi.stubGlobal(
			"URL",
			class extends browserUrl {
				static override createObjectURL = makeUrl;
			},
		);
		const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
		try {
			await choose();
			const saved = makeUrl.mock.calls[0]?.[0];
			const link = click.mock.contexts[0] as HTMLAnchorElement | undefined;
			return saved && { name: link?.download, text: await saved.text() };
		} finally {
			click.mockRestore();
			vi.stubGlobal("URL", browserUrl);
		}
	}

	function markdownExportOption() {
		fireEvent.click(screen.getByRole("button", { name: "Export" }));
		return screen.findByRole("menuitem", { name: /^Markdown/ });
	}

	function exportMarkdown() {
		return downloadedFrom(async () => {
			fireEvent.click(await markdownExportOption());
		});
	}

	async function expectMarkdownUnavailable() {
		const option = await markdownExportOption();
		expect(option.getAttribute("aria-disabled")).toBe("true");
		fireEvent.keyDown(option, { key: "Escape" });
		await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
	}

	it("exports current Markdown with member edits and without pending suggestions", async () => {
		const fileId = "0199a3a0-0000-7000-8000-0000000000b4";
		const chartIds = fileImageIds({ fileId, imageId: "c".repeat(64) });
		if (!chartIds) throw new Error("Not the ids of an image a file keeps");
		const chart = fileImageAddress(chartIds);
		const joining = Promise.withResolvers<null>();
		vi.spyOn(HocuspocusProvider.prototype, "getToken").mockReturnValueOnce(joining.promise);
		openStage(fileId);
		try {
			await screen.findByText("Opening editor");
			await expectMarkdownUnavailable();
		} finally {
			joining.resolve(null);
		}

		const editor = editorOf(await screen.findByText("Ship on Friday."));
		// Another member's change reaches this tab.
		api.send({
			fileId,
			ask: "rewrite",
			markdown: `# Launch plan\n\nShip on **Friday**.\n\n![Launch chart](${chart})`,
		});
		await screen.findByRole("img", { name: "Launch chart" });
		const member = suggestionId("s3", { kind: "member", memberId: SAM.id, name: SAM.name });
		act(() => {
			const { tr, schema } = editor.state;
			const suggested = (name: string) => schema.mark(name, { id: member });
			const sentence = positionOf(editor, "Friday") + "Friday.".length;
			tr.insertText(" Tell sales.", sentence)
				.insert(
					sentence + " Tell sales.".length,
					schema.text(" Maybe Monday.", [suggested(SUGGESTED_INSERTION)]),
				)
				.addMark(1, 1 + "Launch ".length, suggested(SUGGESTED_DELETION))
				.insert(
					tr.doc.content.size,
					schema.node("paragraph", null, schema.text("Draft only."), [
						suggested(SUGGESTED_INSERTION),
					]),
				);
			editor.view.dispatch(tr);
		});

		expect(await exportMarkdown()).toEqual({
			name: "Launch plan.md",
			text: `# Launch plan\n\nShip on **Friday**. Tell sales.\n\n![Launch chart](${chart})`,
		});
	});

	it("says to reload in place of exporting a document holding a block it cannot read", async () => {
		const fileId = "0199a3a0-0000-7000-8000-0000000000b3";
		openStage(fileId);
		await screen.findByText("Ship on Friday.");
		// Somebody on a newer version of the app adds a block this editor has no node for.
		api.send({ fileId, ask: "unknown block" });
		await screen.findByText(/Reload to get the latest editor/);

		expect(await exportMarkdown()).toBeUndefined();
		expect(
			await screen.findByText("This document can’t be exported here", { selector: "h2" }),
		).toBeDefined();
	});

	it("shows current member and bot names on suggestions and keeps their saved names after they leave", async () => {
		const queries = new QueryClient();
		vi.mocked(client.api.workspaces.list).mockReturnValue(Effect.succeed([storyWorkspace]));
		const memberRoster = vi.spyOn(client.api.workspaces, "memberships").mockReturnValue(
			Effect.succeed([
				{
					id: SAM.id,
					role: "editor",
					joinedAt: at,
					member: { ...storyMember, name: "Alex Chen" },
				},
			]),
		);
		const botRoster = vi
			.spyOn(client.api.bots, "list")
			.mockReturnValue(Effect.succeed([{ ...growthDesk, name: "Growth Team" }]));
		openStage("0199a3a0-0000-7000-8000-0000000000e5", queries);
		const editor = editorOf(await screen.findByText("Ship on Friday."));
		const ship = positionOf(editor, "Ship");
		const friday = positionOf(editor, "Friday");
		const member = suggestionId("s1", { kind: "member", memberId: storyMember.id, name: "Alex" });
		const bot = suggestionId("s2", { kind: "bot", botId: growthDesk.id, name: "Alex" });
		act(() => {
			editor.view.dispatch(
				editor.state.tr
					.addMark(ship, ship + 4, editor.schema.mark(SUGGESTED_INSERTION, { id: member }))
					.addMark(friday, friday + 6, editor.schema.mark(SUGGESTED_INSERTION, { id: bot })),
			);
		});
		await screen.findByRole("group", { name: "Suggestion from Alex Chen" });
		await screen.findByRole("group", { name: "Suggestion from Growth Team" });

		memberRoster.mockReturnValue(Effect.succeed([]));
		botRoster.mockReturnValue(Effect.succeed([]));
		await act(() => queries.invalidateQueries());
		await waitFor(() =>
			expect(screen.getAllByRole("group", { name: "Suggestion from Alex" })).toHaveLength(2),
		);
	});

	it("keeps the document and selection in place when a paste is too large", async () => {
		const fileId = "0199a3a0-0000-7000-8000-0000000000b9";
		openStage(fileId);
		const editor = editorOf(await screen.findByText("Ship on Friday."));
		const start = positionOf(editor, "Friday");
		const paste = (text: string) =>
			fireEvent.paste(editor.view.dom, {
				clipboardData: {
					types: ["text/plain"],
					files: [],
					items: [],
					getData: (type: string) => (type === "text/plain" ? text : ""),
				},
			});
		act(() => {
			editor.commands.setTextSelection({ from: start, to: start + "Friday".length });
		});
		const { doc, selection } = editor.state;
		paste("a".repeat(MAX_FILE_CONTENT_CHARACTERS));
		expect(await screen.findByText("Paste is too large", { selector: "h2" })).toBeDefined();
		expect(editorOf(screen.getByText("Ship on Friday."))).toBe(editor);
		expect(editor.state.doc).toBe(doc);
		expect(editor.state.selection.eq(selection)).toBe(true);
		paste("Saturday");
		await screen.findByText("Saved");
		expect((await markdownOf(fileId)).trim()).toBe("# Launch plan\n\nShip on Saturday.");
	});

	it("lets a member suggest more text in a document already at the limit", async () => {
		const fileId = "0199a3a0-0000-7000-8000-0000000000b5";
		openStage(fileId);
		const editor = editorOf(await screen.findByText("Ship on Friday."));
		const markdown = "# Launch plan\n\nShip on Friday.\n\n".padEnd(
			MAX_FILE_CONTENT_CHARACTERS,
			"a",
		);
		api.send({ fileId, ask: "rewrite", markdown });
		await waitFor(() => expect(editor.state.doc.childCount).toBe(3));

		fireEvent.click(screen.getByRole("button", { name: "Editing" }));
		fireEvent.click(await screen.findByRole("menuitem", { name: /^Suggesting/ }));
		act(() => {
			editor.commands.insertContentAt(positionOf(editor, "Friday"), "next ");
		});
		expect(await screen.findByRole("group", { name: "Suggestion from Sam" })).toBeDefined();
		expect(editor.state.doc.child(1).textContent).toBe("Ship on next Friday.");
	});

	it("recovers the full local draft when undo no longer fits after another member's edit", async () => {
		const fileId = "0199a3a0-0000-7000-8000-0000000000b8";
		openStage(fileId);
		const editor = editorOf(await screen.findByText("Ship on Friday."));
		const friday = positionOf(editor, "Friday");
		act(() => {
			editor.commands.deleteRange({ from: friday, to: friday + "Friday".length });
		});
		await screen.findByText("Saved");
		const filled = "# Launch plan\n\nShip on .\n\n".padEnd(MAX_FILE_CONTENT_CHARACTERS, "a");
		api.send({ fileId, ask: "rewrite", markdown: filled });
		await waitFor(() => expect(editor.state.doc.childCount).toBe(3));
		await answerTo(fileId, "refuse next edit for size");
		const rejoin = Promise.withResolvers<null>();
		vi.spyOn(HocuspocusProvider.prototype, "getToken").mockReturnValueOnce(rejoin.promise);
		try {
			act(() => {
				expect(editor.commands.undo()).toBe(true);
				// An independent edit made before the server's refusal gets back.
				editor.commands.insertContentAt({ from: 1, to: 1 + "Launch plan".length }, "My notes");
			});
			expect(
				await screen.findByText("Your latest edits couldn’t be saved", { selector: "h2" }),
			).toBeDefined();
			expect(editorOf(screen.getByText("My notes"))).toBe(editor);
			expect(screen.queryByText("Opening editor")).toBeNull();
			await expectMarkdownUnavailable();
		} finally {
			rejoin.resolve(null);
		}

		const reopened = editorOf(await screen.findByText("Ship on ."));
		await screen.findByText("Saved");
		expect((await markdownOf(fileId)).trim().length).toBe(filled.length);
		act(() => {
			reopened.commands.setContent("<p>Ship on Saturday.</p>");
		});
		await screen.findByText("Saved");
		expect((await markdownOf(fileId)).trim()).toBe("Ship on Saturday.");

		const draft = await downloadedFrom(() => {
			fireEvent.keyDown(window, { key: "F6" });
			fireEvent.click(screen.getByRole("button", { name: "Download draft" }));
		});
		expect(draft?.name).toBe("Launch plan (unsaved).md");
		expect(draft?.text.split("\n", 4)).toEqual(["# My notes", "", "Ship on Friday.", ""]);
		expect(draft?.text.trim().length).toBe(
			filled.length + "Friday".length + "My notes".length - "Launch plan".length,
		);
	});

	it("shows a viewer the live document without offering edits", async () => {
		openStage("0199a3a0-0000-7000-8000-0000000000f1");
		const editor = editorOf(await screen.findByText("Ship on Friday."));
		expect(editor.isEditable).toBe(false);
		expect(screen.getByText("View only")).toBeDefined();
		expect(screen.queryByRole("button", { name: "Editing" })).toBeNull();
		expect(screen.queryByText("Ship on Friday, as version 2 has it.")).toBeNull();
		expect(await exportMarkdown()).toEqual({
			name: "Launch plan.md",
			text: "# Launch plan\n\nShip on Friday.",
		});
	});

	it("waits for the live content and falls back to the saved version if the server refuses the member", async () => {
		const closed = vi.spyOn(HocuspocusProvider.prototype, "onClose");
		openStage(file.id);
		await waitFor(() => {
			expect(screen.getByText("Opening editor")).toBeDefined();
			expect(screen.queryByText("Ship on Friday, as version 2 has it.")).toBeNull();
			expect(document.querySelector("[contenteditable]")).toBeNull();
		});
		await waitFor(() => expect(closed).toHaveBeenCalled());
		expect(await screen.findByRole("button", { name: "Version 2 of 2" })).toBeDefined();
		expect(screen.getByText("Ship on Friday, as version 2 has it.")).toBeDefined();
		expect(await exportMarkdown()).toEqual({ name: "Launch plan.md", text: file.content });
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
