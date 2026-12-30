import { once } from "node:events";
import { HocuspocusProvider } from "@hocuspocus/provider";
import {
	botParticipantOf,
	type ChatDetails,
	type LiveFileKind,
	MAX_FILE_CONTENT_CHARACTERS,
	MESSAGE_MAX_LENGTH,
	type Message,
	type OpenedFile,
	type StreamEvent,
	streamEvent,
	type WorkspaceModelsResponse,
	type WrittenFile,
} from "@sugabots/contracts";
import { fileImageAddress, fileImageIds, NotFound } from "@sugabots/contracts/http";
import {
	LIVE_DOCUMENT_CONTENT,
	SUGGESTED_DELETION,
	SUGGESTED_INSERTION,
	suggestionId,
} from "@sugabots/contracts/live-document";
import { liveDocumentFromText } from "@sugabots/contracts/live-document-text";
import { listedChat, testMember } from "@sugabots/contracts/testing";
import { userText } from "@sugabots/errors";
import { createClient } from "@sugabots/sdk";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
	createMemoryHistory,
	createRootRoute,
	createRoute,
	createRouter,
	type RouterHistory,
	RouterProvider,
} from "@tanstack/react-router";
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
import { Packer, Paragraph, Document as WordDocument } from "docx";
import { Effect } from "effect";
import {
	afterAll,
	afterEach,
	beforeEach,
	describe,
	expect,
	it,
	type MockInstance,
	onTestFinished,
	vi,
} from "vitest";
import { WebSocket as NodeWebSocket } from "ws";
import { XmlElement, XmlText } from "yjs";
import { client } from "@/api.ts";
import { FakeRequest, stubAttachmentUploads } from "@/lib/attachment-upload.test-support.ts";
import { projectChatsKey } from "@/lib/chats.ts";
import { fileKey, filesKey } from "@/lib/files.ts";
import { InRoute } from "@/lib/route.test-support.tsx";
import { SessionContext } from "@/lib/session.ts";
import { accountManager, growthDesk, revenue } from "@/shell/story-fixtures.test-support.ts";
import {
	storyChatFor,
	storyMember,
	storyMessage,
	storyModel,
	storyWorkspace,
} from "@/story-app.test-support.tsx";
import { ToastProvider } from "@/ui/primitives/toast.tsx";
import { TooltipProvider } from "@/ui/primitives/tooltip.tsx";
import { chatDetailsFixture } from "./chat-fixtures.test-support.ts";
import { FileEditorStage, FileStage, FilesPage } from "./Files.tsx";
import type { AskedBot, FileChatPlace } from "./file-chat.ts";
import { LiveDeck } from "./LiveDeck.tsx";
import { LiveDocument } from "./LiveDocument.tsx";
import { type Editing, useJoinedDocument } from "./live-editor.tsx";
import { hidingTestFile } from "./powerpoint-import-test-file.test-support.ts";
import {
	LINKED_IMAGE_LINK,
	png,
	wordImportTestFile,
} from "./word-import-test-file.test-support.ts";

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

// The app is bundled with pptxtojson's ES module, which Vite takes by its
// `module` field. Node takes its UMD build by `main`, whose exports it can't
// find by name.
vi.mock("pptxtojson", () => import("pptxtojson/dist/index.js"));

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
/** Growth Desk as an editor is given it, with nothing holding a message to it back. */
const askedGrowthDesk = {
	...growthDesk,
	repliesIn: () => ({
		repliers: [],
		model: undefined,
		held: false,
		loading: undefined,
		hint: undefined,
	}),
} satisfies Partial<AskedBot>;
const plannerIdentity = {
	...askedGrowthDesk,
	isCreator: true,
	id: PLANNER_ID,
	name: "Planner",
	handle: "planner",
	color: "green",
	eyes: "pill",
	shape: "circle",
} as const;
const CHAT_ID = "0199a3a0-0000-7000-8000-0000000000c1";
const FEED_ID = "0199a3a0-0000-7000-8000-0000000000c2";

const chatDetails = chatDetailsFixture(
	{ ...storyChatFor(growthDesk), id: CHAT_ID, title: "Launch" },
	{ projectBots: [botParticipantOf(growthDesk)] },
);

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
}: {
	fileId: string;
	title?: string;
	as?: Editing;
	bot?: AskedBot;
}) {
	const joined = useJoinedDocument({ id: fileId, kind: "markdown" }, as.id, ignore);
	if (joined?.state !== "open") return null;
	return (
		<LiveDocument
			joined={joined}
			title={title}
			as={as}
			bot={bot}
			presenceSlot={document.body}
			statusSlot={null}
			suggestionsInChat={undefined}
		/>
	);
}

function renderEditor(props: Parameters<typeof LiveDocumentOn>[0]) {
	return render(
		<TooltipProvider>
			<LiveDocumentOn {...props} />
		</TooltipProvider>,
		{ wrapper: ToastProvider },
	);
}

async function editing(fileId: string, bot?: AskedBot) {
	renderEditor({ fileId, bot });
	await screen.findByRole("heading", { name: "Launch plan" });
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
	ask:
		| "count blocks"
		| "count refusals"
		| "edit requests"
		| "refuse next edit for size"
		| "text"
		| "html",
) {
	const answer = new Promise((resolve) => api.once("message", resolve));
	api.send({ fileId, ask });
	return await answer;
}

/**
 * Has the stand-in API write into `fileId`'s live document the first
 * `before` in it replaced with `after`, as the suggestion `suggestionId`,
 * reaching every editor in it as a bot's answer to an edit request does.
 */
async function suggest(
	fileId: string,
	suggestion: { suggestionId: string; before: string; after: string },
) {
	const written = new Promise((resolve) => api.once("message", resolve));
	api.send({ fileId, ask: "suggest", ...suggestion });
	await written;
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
			bot: { ...plannerIdentity, chatId: CHAT_ID },
		});

		expect(await screen.findByRole("heading", { name: "Launch plan" })).toBeDefined();
		expect(screen.getByText("Ship on Friday.")).toBeDefined();

		api.send({ fileId: FILE_ID, ask: "rewrite" });

		expect(await screen.findByText("Ship on Monday.")).toBeDefined();
		expect(await screen.findByRole("img", { name: "Planner" })).toBeDefined();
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
		await editing(fileId);
		// Somebody on a newer version of the app adds a block this editor has no node for.
		api.send({ fileId, ask: "unknown block" });

		expect(await screen.findByRole("alert")).toHaveProperty(
			"textContent",
			expect.stringContaining("Reload to get the latest editor"),
		);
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
function LiveDeckOn({ fileId, bot }: { fileId: string; bot?: AskedBot }) {
	const joined = useJoinedDocument({ id: fileId, kind: "slides" }, SAM.id, ignore);
	if (joined?.state !== "open") return null;
	return (
		<ToastProvider>
			<LiveDeck
				joined={joined}
				title="Launch review"
				as={SAM}
				bot={bot}
				onPresent={ignore}
				presenceSlot={document.body}
				statusSlot={null}
				suggestionsInChat={undefined}
			/>
		</ToastProvider>
	);
}

describe("a deck being edited live", () => {
	it("imports the slides a PowerPoint file hides as skipped, and skips a slide or presents it again from its menu, for everyone", async () => {
		const fileId = "0199a3a0-0000-7000-8000-0000000000d6";
		const bytes = await hidingTestFile([
			{ words: "Opening" },
			{ words: "Backup figures", show: "0" },
			{ words: "Close" },
		]);

		showFilesPage(fileId);
		await pick(new File([bytes], "review.pptx"), fileId);

		const strip = within(await screen.findByRole("navigation", { name: "Slides" }));
		const slideNames = () => strip.getAllByRole("button", { name: /^Slide \d/ }).map(nameOfElement);
		await waitFor(() =>
			expect(slideNames()).toEqual([
				"Slide 1: Opening",
				"Slide 2, skipped when presenting: Backup figures",
				"Slide 3: Close",
			]),
		);
		await waitFor(async () => expect(await skippedSaved(fileId)).toEqual([false, true, false]));

		fireEvent.click(strip.getByRole("button", { name: "More for slide 2" }));
		fireEvent.click(await screen.findByRole("menuitem", { name: "Unskip slide" }));

		await waitFor(() => expect(slideNames()[1]).toBe("Slide 2: Backup figures"));
		await waitFor(async () => expect(await skippedSaved(fileId)).toEqual([false, false, false]));
		fireEvent.click(strip.getByRole("button", { name: "More for slide 2" }));
		fireEvent.click(await screen.findByRole("menuitem", { name: "Skip slide" }));
		await waitFor(async () => expect(await skippedSaved(fileId)).toEqual([false, true, false]));
	});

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
		expect(screen.queryByRole("button", { name: "Add to slide" })).toBeNull();
		expect(screen.queryByRole("button", { name: "New slide" })).toBeNull();
		fireEvent.click(within(slide).getByRole("button", { name: "Next slide" }));
		expect(await within(slide).findByRole("heading", { name: "Goals" })).toBeDefined();
	});

	describe("adding an image from the menu over the slide", () => {
		/** The file the browser was last given an address for, which it decodes. */
		let addressed: Blob | undefined;
		beforeEach(() => {
			const browserUrl = URL;
			vi.stubGlobal(
				"URL",
				class extends browserUrl {
					static override createObjectURL = (file: Blob) => {
						addressed = file;
						return "blob:picked";
					};
					static override revokeObjectURL = ignore;
				},
			);
			// jsdom decodes no image. A browser decodes a whole PNG file, which ends with its closing
			// chunk, and refuses one cut short.
			Object.defineProperty(HTMLImageElement.prototype, "decode", {
				configurable: true,
				value: async () => {
					const bytes = new Uint8Array(await (addressed ?? new Blob()).arrayBuffer());
					const end = bytes.slice(-PNG_END.length);
					if (end.length < PNG_END.length || end.some((byte, index) => byte !== PNG_END[index])) {
						throw new DOMException("Cannot decode the image.", "EncodingError");
					}
				},
			});
		});
		afterEach(() => {
			Reflect.deleteProperty(HTMLImageElement.prototype, "decode");
			addressed = undefined;
		});

		/** A whole PNG file the member picks, 4 by 3 pixels of blue. */
		const chart = () => new File([png(4, 3, [47, 111, 235])], "chart.png");

		/**
		 * Opens the deck `fileId` and, from its Add to slide menu, the image picker,
		 * as the member does: the slide on the stage, and how to pick a file.
		 */
		async function openImagePicker(fileId: string) {
			const { container } = render(
				<TooltipProvider>
					<LiveDeckOn fileId={fileId} />
				</TooltipProvider>,
			);
			const slide = await screen.findByRole("region", { name: "Current slide" });
			await within(slide).findByRole("heading", { name: "Launch review" });
			fireEvent.click(await screen.findByRole("button", { name: "Add to slide" }));
			fireEvent.click(await screen.findByRole("menuitem", { name: "Image" }));
			const picker = container.querySelector<HTMLInputElement>("input[type=file]");
			if (!picker) throw new Error("No image picker");
			return {
				slide,
				pick: (file: File) => fireEvent.change(picker, { target: { files: [file] } }),
			};
		}

		/**
		 * Holds back each image the member uploads until `release`, then sends it on
		 * to the stand-in API, through a client of its own: the app's keeps the
		 * stand-in for its route that an earlier test put there.
		 */
		function holdingUploads() {
			const { keepImage } = createClient({ baseUrl: `${origin}/api` }).api.liveFiles;
			const released = Promise.withResolvers<void>();
			const upload = vi.spyOn(client.api.liveFiles, "keepImage").mockImplementation((request) =>
				Effect.andThen(
					Effect.promise(() => released.promise),
					keepImage(request),
				),
			);
			return { upload, release: () => released.resolve() };
		}

		/** How many boxes the slide on the stage, `slide`, draws. */
		const boxesOn = (slide: HTMLElement) => slide.querySelectorAll("[data-slide-box]").length;

		it("refuses an image the browser can't decode, though it starts as an image does, and adds no box for it", async () => {
			const { upload } = holdingUploads();
			const { slide, pick } = await openImagePicker(DECK_ID);
			const boxes = boxesOn(slide);
			const cutShort = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

			pick(new File([cutShort], "chart.png"));

			expect(
				await screen.findByText(
					"The image wasn't added. Your browser couldn't read it, so it may be damaged.",
				),
			).toBeDefined();
			expect(boxesOn(slide)).toBe(boxes);
			expect(upload).not.toHaveBeenCalled();
		});

		it("adds a picked image in a box of its own on the slide, once it has uploaded, for everyone", async () => {
			const fileId = "0199a3a0-0000-7000-8000-0000000000da";
			const { upload, release } = holdingUploads();
			const { slide, pick } = await openImagePicker(fileId);
			const boxes = boxesOn(slide);

			pick(chart());
			await waitFor(() => expect(upload).toHaveBeenCalledOnce());
			expect(boxesOn(slide)).toBe(boxes);
			release();

			expect(await within(slide).findByRole("img", { name: "chart" })).toBeDefined();
			expect(boxesOn(slide)).toBe(boxes + 1);
			await waitFor(async () =>
				expect(await answerTo(fileId, "html")).toMatchObject({
					html: expect.stringMatching(
						new RegExp(
							`data-role="image".*\\n\\s*<p><img alt="chart" data-address="/api/files/${fileId}/images/[0-9a-f]{64}"></p>`,
						),
					),
				}),
			);
		});

		it("adds the image nowhere when another member deletes its slide while it uploads, and says so", async () => {
			const fileId = "0199a3a0-0000-7000-8000-0000000000dc";
			const { upload, release } = holdingUploads();
			const { slide, pick } = await openImagePicker(fileId);

			pick(chart());
			await waitFor(() => expect(upload).toHaveBeenCalledOnce());
			await kimDeletesFirstSlide(fileId, slide);
			release();

			expect(
				await screen.findByText("The image wasn't added. The slide it was for was deleted."),
			).toBeDefined();
			const { html } = (await answerTo(fileId, "html")) as { html: string };
			expect(html).not.toContain("<img");
		});

		it.each([
			["just after the member types", "the image", "0199a3a0-0000-7000-8000-0000000000dd"],
			["just before the member types", "what they typed", "0199a3a0-0000-7000-8000-0000000000de"],
		] as const)(
			"keeps an image that lands %s apart from their typing, so one undo takes back %s alone",
			async (_, undone, fileId) => {
				const { upload, release } = holdingUploads();
				const { slide, pick } = await openImagePicker(fileId);
				const title = within(slide).getByRole("heading", { name: "Launch review" });
				const editor = editorOf(title);
				const type = () =>
					editor.view.dispatch(
						editor.state.tr.insertText("Our ", positionOf(editor, "Launch review")),
					);
				pick(chart());
				await waitFor(() => expect(upload).toHaveBeenCalledOnce());

				if (undone === "the image") type();
				release();
				await within(slide).findByRole("img", { name: "chart" });
				if (undone === "what they typed") type();
				act(() => {
					editor.commands.undo();
				});

				const imageKept = undone === "what they typed";
				expect(within(slide).queryByRole("img", { name: "chart" }) !== null).toBe(imageKept);
				expect(title.textContent).toBe(imageKept ? "Launch review" : "Our Launch review");
			},
		);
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

/** How a PNG file ends: its closing chunk's name, IEND, and checksum. */
const PNG_END = [0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82];

/**
 * Has another member, Kim, delete the first slide of the deck `fileId`, the
 * one on the stage, `slide`, and waits until the slide after it is there.
 */
async function kimDeletesFirstSlide(fileId: string, slide: HTMLElement) {
	const { result } = renderHook(() =>
		useJoinedDocument({ id: fileId, kind: "slides" }, "kim", ignore),
	);
	await waitFor(() => expect(result.current?.state).toBe("open"));
	const joined = result.current;
	if (joined?.state !== "open") throw new Error("Kim never joined the deck");
	const slides = joined.provider.document.getXmlFragment(LIVE_DOCUMENT_CONTENT);
	await waitFor(() => expect(slides.length).toBe(2));
	act(() => slides.delete(0, 1));
	await within(slide).findByRole("heading", { name: "Goals" });
}

/** Whether each slide of the deck `fileId`, as the stand-in API saves it, is skipped when presenting. */
async function skippedSaved(fileId: string): Promise<boolean[]> {
	const { html } = (await answerTo(fileId, "html")) as { html: string };
	return (html.match(/<section\b[^>]*>/g) ?? []).map((tag) => /\sdata-skipped\b/.test(tag));
}

const nameOfElement = (element: HTMLElement) => element.getAttribute("aria-label");

async function openRequest(words: string, bot: { name: string }) {
	const editor = editorOf(screen.getByText(words, { exact: false }));
	return openRequestForRange(editor, words, words, bot);
}

async function openRequestForRange(
	editor: Editor,
	first: string,
	last: string,
	bot: { name: string },
) {
	editor
		.chain()
		.focus()
		.setTextSelection({
			from: positionOf(editor, first),
			to: positionOf(editor, last) + last.length,
		})
		.run();
	return editSelectedText(bot);
}

async function editSelectedText(bot: { name: string }) {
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
		vi.spyOn(client.api.workspaces, "list").mockReturnValue(Effect.succeed([storyWorkspace]));
		serveModels([storyModel]);
		vi.spyOn(client.api.chats, "get").mockReturnValue(Effect.succeed(chatDetails()));
		// The stage follows the file's chat while the file is open, with the chat shown or not.
		vi.spyOn(client.events, "chat").mockReturnValue(chatEvents().stream);
	});

	function serveModels(models: readonly { modelId: string; directChatsOnly?: true }[]) {
		vi.spyOn(client.api.modelProviders, "listEnabledModels").mockReturnValue(
			Effect.succeed({ models, defaultModel: null } as WorkspaceModelsResponse),
		);
	}

	function projectChat(id: string): ChatDetails["chat"] {
		return { ...storyChatFor(growthDesk), id, rootChatId: id, working: false };
	}

	function withProjectChats(...chats: ReturnType<typeof storyChatFor>[]) {
		const queries = new QueryClient();
		queries.setQueryData(projectChatsKey(storyWorkspace.id, growthDesk.defaultProjectId), {
			chats: chats.map((chat) => listedChat(chat)),
			automations: [],
			runs: [],
		});
		return queries;
	}

	function openStage(
		fileId: string,
		{
			onClose = () => {},
			owner = { bot: growthDesk },
			chatId = CHAT_ID,
			lastEditChatId,
			besideChat,
			kind = file.kind,
			history,
			queries,
		}: {
			onClose?: () => void;
			owner?: FileChatPlace["owner"];
			chatId?: string | null;
			lastEditChatId?: string;
			besideChat?: ChatDetails["chat"];
			kind?: LiveFileKind;
			history?: RouterHistory;
			queries?: QueryClient;
		} = {},
	) {
		const currentFile = { ...file, id: fileId, chatId, lastEditChatId, kind };
		return render(
			<TooltipProvider>
				<InRoute history={history} queries={queries}>
					<SessionContext value={{ user: storyMember, error: undefined, refresh: async () => {} }}>
						<FileEditorStage
							place={{
								file: currentFile,
								owner,
								memberId: SAM.id,
								besideChat,
							}}
							listed={undefined}
							file={currentFile}
							as={SAM}
							view={{
								versions: [file.shownVersion],
								now: new Date(at),
								onVersionChange: () => {},
								onClose,
							}}
						/>
					</SessionContext>
				</InRoute>
			</TooltipProvider>,
		);
	}

	/** Captures the file the browser would download when the member chooses an action. */
	async function downloadedFrom(choose: (clicked: Promise<void>) => void | Promise<void>) {
		const makeUrl = vi.fn((_blob: Blob) => "blob:export");
		const browserUrl = URL;
		vi.stubGlobal(
			"URL",
			class extends browserUrl {
				static override createObjectURL = makeUrl;
			},
		);
		const clicked = Promise.withResolvers<void>();
		const click = vi
			.spyOn(HTMLAnchorElement.prototype, "click")
			.mockImplementation(clicked.resolve);
		try {
			await choose(clicked.promise);
			const saved = makeUrl.mock.calls[0]?.[0];
			const link = click.mock.contexts[0] as HTMLAnchorElement | undefined;
			return saved && { name: link?.download, text: await saved.text() };
		} finally {
			click.mockRestore();
			vi.stubGlobal("URL", browserUrl);
		}
	}

	/** Opens Export, which a phone keeps in File actions, and finds one of its formats. */
	async function openExportOption(name: RegExp) {
		fireEvent.click(screen.getByRole("button", { name: "File actions" }));
		fireEvent.click(await screen.findByRole("menuitem", { name: "Export" }));
		return screen.findByRole("menuitem", { name });
	}

	function exportMarkdown() {
		return downloadedFrom(async () => {
			fireEvent.click(await openExportOption(/^Markdown/));
		});
	}

	async function expectMarkdownUnavailable() {
		const option = await openExportOption(/^Markdown/);
		expect(option.getAttribute("aria-disabled")).toBe("true");
		// Escape closes one menu at a time: Export, then File actions.
		fireEvent.keyDown(option, { key: "Escape" });
		await waitFor(() => expect(screen.queryByRole("menuitem", { name: /^Markdown/ })).toBeNull());
		fireEvent.keyDown(screen.getByRole("menuitem", { name: "Export" }), { key: "Escape" });
		await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
	}

	it("shows a refused PowerPoint table in the editor and downloads the next successful export under its server filename", async () => {
		const message =
			"Table 2 on slide 3 takes this deck over the PowerPoint export limit. Remove rows or columns.";
		const send = vi
			.fn<typeof fetch>()
			.mockResolvedValueOnce(Response.json({ _tag: "Conflict", message }, { status: 409 }))
			.mockResolvedValueOnce(
				new Response("rendered deck", {
					headers: {
						"content-type":
							"application/vnd.openxmlformats-officedocument.presentationml.presentation",
						"content-disposition":
							"attachment; filename=\"R_sum_.pptx\"; filename*=UTF-8''R%C3%A9sum%C3%A9.pptx",
					},
				}),
			);
		const downloads = createClient({ baseUrl: origin, fetch: send }).api.liveFiles;
		vi.spyOn(client.api.liveFiles, "downloadPowerPoint").mockImplementation(
			downloads.downloadPowerPoint,
		);
		openStage("0199a3a0-0000-7000-8000-0000000000d9", { kind: "slides" });
		await screen.findByRole("navigation", { name: "Slides" });
		async function choosePowerPoint() {
			fireEvent.click(await openExportOption(/^PowerPoint/));
		}

		const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
		try {
			await choosePowerPoint();
			const notice = await screen.findByRole("alert");
			expect(notice.textContent).toContain("PowerPoint export failed");
			expect(notice.textContent).toContain(message);
			expect(click).not.toHaveBeenCalled();
		} finally {
			click.mockRestore();
		}
		const saved = await downloadedFrom(async (clicked) => {
			await choosePowerPoint();
			await clicked;
		});
		expect(saved).toEqual({
			name: "Résumé.pptx",
			text: "rendered deck",
		});
	});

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

	it("tells the member why a deck whose every slide is skipped has no PDF, and saves one once a slide is presented again", async () => {
		const fileId = "0199a3a0-0000-7000-8000-0000000000d7";
		const message =
			"The export couldn't draw a picture on slide 2. Try again or replace the picture with a PNG.";
		const send = vi
			.fn<typeof fetch>()
			.mockResolvedValueOnce(Response.json({ _tag: "Conflict", message }, { status: 409 }))
			.mockResolvedValueOnce(
				new Response("rendered deck", { headers: { "content-type": "application/pdf" } }),
			);
		const downloads = createClient({ baseUrl: origin, fetch: send }).api.liveFiles;
		vi.spyOn(client.api.liveFiles, "downloadPdf").mockImplementation(downloads.downloadPdf);
		openStage(fileId, { kind: "slides" });
		const strip = within(await screen.findByRole("navigation", { name: "Slides" }));
		async function chooseSlideAction(number: number, name: "Skip slide" | "Unskip slide") {
			fireEvent.click(await strip.findByRole("button", { name: `More for slide ${number}` }));
			fireEvent.click(await screen.findByRole("menuitem", { name }));
			await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
		}
		async function savePdf() {
			fireEvent.click(await openExportOption(/^PDF/));
		}
		await chooseSlideAction(1, "Skip slide");
		await chooseSlideAction(2, "Skip slide");
		await waitFor(() =>
			expect(strip.getAllByRole("button", { name: /, skipped when presenting: / })).toHaveLength(2),
		);
		await savePdf();

		expect(await screen.findByText("Every slide is skipped", { selector: "h2" })).toBeDefined();
		expect(send).not.toHaveBeenCalled();

		await chooseSlideAction(2, "Unskip slide");
		await savePdf();
		const notice = await screen.findByRole("alert");
		expect(notice.textContent).toContain("PDF export failed");
		expect(notice.textContent).toContain(message);

		const saved = await downloadedFrom(async (clicked) => {
			await savePdf();
			await clicked;
		});
		expect(saved).toEqual({ name: `${file.title}.pdf`, text: "rendered deck" });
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
		openStage("0199a3a0-0000-7000-8000-0000000000e5", { queries });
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

	it("shows a viewer the live document and its chat without offering edits", async () => {
		openStage("0199a3a0-0000-7000-8000-0000000000f1", { chatId: null, lastEditChatId: CHAT_ID });
		const editor = editorOf(await screen.findByText("Ship on Friday."));
		expect(editor.isEditable).toBe(false);
		expect(screen.getByText("View only")).toBeDefined();
		expect(screen.queryByRole("button", { name: "Editing" })).toBeNull();
		expect(screen.queryByText("Ship on Friday, as version 2 has it.")).toBeNull();
		expect(await exportMarkdown()).toEqual({
			name: "Launch plan.md",
			text: "# Launch plan\n\nShip on Friday.",
		});
		fireEvent.click(screen.getByRole("button", { name: "Chat" }));
		const chat = within(await screen.findByRole("complementary", { name: "File chat" }));
		expect(await chat.findByRole("heading", { name: "Launch" })).toBeDefined();
		expect(chat.queryByRole("textbox")).toBeNull();
		expect(chat.queryByRole("button", { name: "Send message" })).toBeNull();
	});

	it("keeps the open chat when the file was made in a different chat", async () => {
		openStage("0199a3a0-0000-7000-8000-0000000000e7", { besideChat: projectChat(FEED_ID) });
		const editor = editorOf(await screen.findByText("Ship on Friday."));
		const from = positionOf(editor, "Friday");
		act(() => {
			editor
				.chain()
				.focus()
				.setTextSelection({ from, to: from + "Friday".length })
				.run();
		});
		const toolbar = within(await screen.findByRole("toolbar", { name: "Selected text" }));
		expect(toolbar.queryByRole("button", { name: "Edit with bot" })).toBeNull();
		expect(screen.queryByRole("button", { name: "Chat" })).toBeNull();
	});

	it.each([
		{
			creator: "has a private model",
			bots: [{ ...growthDesk, model: undefined }, accountManager],
			answers: growthDesk,
		},
		{ creator: "left the project", bots: [accountManager], answers: accountManager },
		{
			creator: "has no model",
			bots: [
				{ ...growthDesk, model: null },
				{ ...accountManager, model: undefined },
			],
			answers: accountManager,
		},
		{
			creator: "has an unavailable model",
			bots: [{ ...growthDesk, model: "retired-model" }, accountManager],
			answers: accountManager,
		},
	])(
		"names the answering bot and sends edits to the run's chat when the creator $creator",
		async ({ bots, answers }) => {
			const project = { ...revenue, leadBotId: accountManager.id };
			const feed = {
				...projectChat(FEED_ID),
				projectId: project.id,
				kind: "automation_feed",
			} as const;
			const run = { ...feed, kind: "run", id: CHAT_ID } as const;
			const details = chatDetails({ chat: run, projectBots: bots.map(botParticipantOf) });
			vi.spyOn(client.api.projects, "listBots").mockReturnValue(Effect.succeed(bots));
			vi.mocked(client.api.chats.get).mockReturnValue(Effect.succeed(details));
			const send = vi
				.spyOn(client.api.files, "requestEdit")
				.mockReturnValue(Effect.succeed({ id: "edit-request", chatId: run.id } as Message));
			openStage("0199a3a0-0000-7000-8000-0000000007e1", { owner: { project }, besideChat: feed });
			fireEvent.click(await screen.findByRole("button", { name: "Chat" }));
			const panel = within(screen.getByRole("complementary", { name: "File chat" }));
			const composer = await panel.findByRole("textbox", {
				name: `Message ${answers.name} about this file`,
			});
			composer.textContent = "Add the run's findings";
			fireEvent.input(composer);
			const submit = panel.getByRole("button", { name: "Send message" });
			await waitFor(() => expect(submit).toHaveProperty("disabled", false));
			fireEvent.click(submit);
			await waitFor(() =>
				expect(send.mock.calls[0]?.[0].payload).toMatchObject({
					chatId: run.id,
					botId: answers.id,
				}),
			);
		},
	);

	it("keeps an inline edit unsent until the creator or the default bot can reply", async () => {
		// Only the check for models: the editor's menus and live syncing rely on the other timers.
		vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setInterval", "clearInterval"] });
		onTestFinished(() => void vi.useRealTimers());
		const serveBots = (defaultBotModel: string) =>
			vi.spyOn(client.api.projects, "listBots").mockReturnValue(
				Effect.succeed([
					{ ...growthDesk, model: null },
					{ ...accountManager, model: defaultBotModel },
				]),
			);
		serveBots("retired-model");
		const send = vi
			.spyOn(client.api.files, "requestEdit")
			.mockReturnValue(Effect.succeed({ id: "edit-request", chatId: CHAT_ID } as Message));
		const openPlan = async () => {
			const stage = openStage("0199a3a0-0000-7000-8000-0000000007e2", {
				owner: { project: { ...revenue, leadBotId: accountManager.id } },
			});
			await screen.findByText("Ship on Friday.");
			return stage;
		};
		const stage = await openPlan();
		const instruction = "Move it to Monday";
		const field = await openRequest("Friday", growthDesk);
		fireEvent.change(field, { target: { value: instruction } });
		await screen.findByRole("textbox", {
			description: `${growthDesk.name} has no model yet. Choose a model.`,
		});
		expect(screen.getByRole("button", { name: "Send" })).toHaveProperty("disabled", true);
		fireEvent.keyDown(field, { key: "Enter" });
		expect(send).not.toHaveBeenCalled();

		fireEvent.pointerDown(document.body);
		expect(field.isConnected).toBe(false);
		expect(await openRequest("Ship", growthDesk)).toHaveProperty("value", instruction);

		// As following the reason's link to the bot's settings does.
		stage.unmount();
		await openPlan();
		expect(await openRequest("Ship", growthDesk)).toHaveProperty("value", instruction);

		// An Admin moves the bots on a model they turned off to another.
		serveBots("new-model");
		serveModels([{ modelId: "new-model" }]);
		await vi.advanceTimersByTimeAsync(30_000);
		const sendable = await screen.findByRole("textbox", {
			name: `What ${accountManager.name} should change`,
			description: "",
		});
		const rewritten = "Move it to Tuesday";
		fireEvent.change(sendable, { target: { value: "" } });
		fireEvent.change(sendable, { target: { value: rewritten } });
		fireEvent.pointerDown(document.body);
		expect(await openRequest("Friday", accountManager)).toHaveProperty("value", rewritten);
		fireEvent.click(screen.getByRole("button", { name: "Send" }));
		await waitFor(() =>
			expect(send.mock.calls[0]?.[0].payload).toMatchObject({
				botId: accountManager.id,
				instruction: rewritten,
			}),
		);
	});

	it("sends a kept edit to the chat it shows when the one the member chose was resolved meanwhile", async () => {
		const chat = storyChatFor(growthDesk);
		const launch = { ...chat, id: CHAT_ID, title: "Launch" };
		const release = { ...chat, id: FEED_ID, title: "Release" };
		const send = vi
			.spyOn(client.api.files, "requestEdit")
			.mockReturnValue(Effect.succeed({ id: "edit-request", chatId: CHAT_ID } as Message));
		const openPlan = async (
			bot: typeof growthDesk,
			...chats: Parameters<typeof withProjectChats>
		) => {
			const stage = openStage("0199a3a0-0000-7000-8000-0000000007e4", {
				owner: { bot },
				chatId: null,
				lastEditChatId: CHAT_ID,
				queries: withProjectChats(...chats),
			});
			await screen.findByText("Ship on Friday.");
			return stage;
		};
		const stage = await openPlan({ ...growthDesk, model: null }, launch, release);
		const field = await openRequest("Friday", growthDesk);
		fireEvent.change(screen.getByRole("combobox", { name: "Post in" }), {
			target: { value: FEED_ID },
		});
		fireEvent.change(field, { target: { value: "Move it to Monday" } });
		stage.unmount();

		await openPlan(growthDesk, launch, { ...release, resolvedAt: at });
		const again = await openRequest("Friday", growthDesk);
		expect(again).toHaveProperty("value", "Move it to Monday");
		expect(screen.getByRole("option", { name: "Launch", selected: true })).toBeDefined();
		fireEvent.keyDown(again, { key: "Enter" });
		await waitFor(() => expect(send.mock.calls[0]?.[0].payload.chatId).toBe(CHAT_ID));
	});

	it("holds a message to a run's chat while the bot's model only works in direct chats, but not to a new chat", async () => {
		const bot = { ...growthDesk, model: "subscription-model" };
		serveModels([{ modelId: bot.model, directChatsOnly: true }]);
		vi.mocked(client.api.chats.get).mockReturnValue(
			Effect.succeed(chatDetails({ chat: { kind: "run" } })),
		);
		vi.spyOn(client.api.events, "reportTyping").mockReturnValue(Effect.void);
		openStage("0199a3a0-0000-7000-8000-0000000007e3", {
			owner: { bot },
			chatId: null,
			lastEditChatId: CHAT_ID,
		});
		fireEvent.click(await screen.findByRole("button", { name: "Chat" }));
		const composer = await screen.findByRole("textbox", {
			description: `${bot.name}'s model only works in direct chats. Ask a workspace Admin to enable a model for projects and automations.`,
		});
		composer.textContent = "Shorten the introduction";
		fireEvent.input(composer);
		const submit = screen.getByRole("button", { name: "Send message" });
		expect(submit).toHaveProperty("disabled", true);

		fireEvent.click(screen.getByRole("button", { name: "Launch, switch chat" }));
		fireEvent.click(await screen.findByRole("menuitem", { name: "New chat" }));
		await waitFor(() => expect(submit).toHaveProperty("disabled", false));
		expect(composer.textContent).toBe("Shorten the introduction");
	});

	it("leaves the chat it is open beside as that chat, and asks for edits from selected text there", async () => {
		const send = vi
			.spyOn(client.api.files, "requestEdit")
			.mockReturnValueOnce(Effect.succeed({ id: "edit-request", chatId: CHAT_ID } as Message))
			.mockReturnValueOnce(Effect.die(new Error("Response lost")));
		openStage("0199a3a0-0000-7000-8000-0000000000e9", { besideChat: projectChat(CHAT_ID) });
		await screen.findByText("Ship on Friday.");
		expect(screen.queryByRole("complementary", { name: "File chat" })).toBeNull();
		expect(screen.queryByRole("button", { name: "Chat" })).toBeNull();
		const field = await openRequest("Friday", growthDesk);
		fireEvent.change(field, { target: { value: "Move it to Monday" } });
		fireEvent.keyDown(field, { key: "Enter" });
		await waitFor(() => expect(send.mock.calls[0]?.[0].payload.chatId).toBe(CHAT_ID));

		// The chat has no record of a request that went unconfirmed, so the editor says so.
		const again = await openRequest("Ship", growthDesk);
		fireEvent.change(again, { target: { value: "Use a stronger verb" } });
		fireEvent.keyDown(again, { key: "Enter" });
		expect(await screen.findByRole("button", { name: "Retry" })).toBeDefined();
	});

	it("says in the editor who is at work in the chat it covers on a phone", async () => {
		vi.spyOn(client.api.chats, "get").mockReturnValue(Effect.succeed(chatAtWork()));
		openStage("0199a3a0-0000-7000-8000-0000000000eb", { besideChat: projectChat(CHAT_ID) });
		expect(
			await screen.findByRole("status", { name: `${growthDesk.name} is typing` }),
		).toBeDefined();
	});

	it("interrupts the reply in the file's chat when the member has permission", async () => {
		const details = chatAtWork();
		const turnId = "0199a3a0-0000-7000-8000-000000000fd1";
		const interrupt = vi.spyOn(client.api.chats, "interruptTurn").mockReturnValue(Effect.void);
		vi.mocked(client.api.chats.get).mockReturnValue(
			Effect.succeed({
				...details,
				permissions: {
					approveToolCallsIn: [],
					approveComputerRequests: false,
					interruptTurns: [{ replyId: "0199a3a0-0000-7000-8000-0000000000d6", turnId }],
				},
			}),
		);
		openStage("0199a3a0-0000-7000-8000-0000000000e7");
		fireEvent.click(await screen.findByRole("button", { name: "Chat" }));
		const panel = within(await screen.findByRole("complementary", { name: "File chat" }));
		const stop = await panel.findByRole("button", { name: "Interrupt reply" });
		fireEvent.click(stop);
		await waitFor(() =>
			expect(interrupt).toHaveBeenCalledWith({ params: { chatId: CHAT_ID, turnId } }),
		);
		expect(stop).toHaveProperty("disabled", true);
	});

	it("tells a viewer, who has no composer, who is at work at the foot of the chat", async () => {
		vi.spyOn(client.api.chats, "get").mockReturnValue(Effect.succeed(chatAtWork()));
		openStage("0199a3a0-0000-7000-8000-0000000000f1", { chatId: null, lastEditChatId: CHAT_ID });
		fireEvent.click(await screen.findByRole("button", { name: "Chat" }));
		const chat = within(await screen.findByRole("complementary", { name: "File chat" }));
		expect(await chat.findByRole("status", { name: `${growthDesk.name} is typing` })).toBeDefined();
		expect(chat.queryByRole("textbox")).toBeNull();
	});

	describe("opened at an edit request", () => {
		const fileId = "0199a3a0-0000-7000-8000-0000000000e7";
		const otherFile = { ...file, id: "0199a3a0-0000-7000-8000-0000000000e8", title: "Pricing" };
		const asked = editRequest("0199a3a0-0000-7000-8000-0000000000a1", fileId, "Move it to Monday");
		const askedElsewhere = editRequest(
			"0199a3a0-0000-7000-8000-0000000000a2",
			otherFile.id,
			"Raise the price",
		);

		beforeEach(() => {
			vi.spyOn(client.api.events, "reportTyping").mockReturnValue(Effect.void);
			vi.spyOn(client.api.files, "listInProject").mockReturnValue(
				Effect.succeed([{ ...file, id: fileId }, otherFile]),
			);
		});

		function serveRequests(messages: Message[]) {
			vi.mocked(client.api.chats.get).mockImplementation(({ params }) => {
				return Effect.succeed(
					chatDetails({
						chat: { id: params.chatId, rootChatId: params.chatId },
						messages: params.chatId === CHAT_ID ? messages : [],
					}),
				);
			});
		}

		/** The card of the request for `title` in the file's chat. */
		const requestCard = (title: string) =>
			screen.findByRole("group", {
				name: `Edit request for “${title}” sent to ${growthDesk.name}`,
			});

		it("shows the file from its own request, and goes to another file's request where it was asked", async () => {
			serveRequests([askedElsewhere, asked]);
			const history = createMemoryHistory();
			openStage(fileId, { chatId: null, lastEditChatId: CHAT_ID, history });
			fireEvent.click(await screen.findByRole("button", { name: "Chat" }));
			fireEvent.click(within(await requestCard(file.title)).getByRole("button", { name: "View" }));
			expect(screen.queryByRole("complementary", { name: "File chat" })).toBeNull();
			// The chat is there while the editor joins, so View can show the file before it has.
			expect(await screen.findByText("Ship on Friday.")).toBeDefined();

			fireEvent.click(screen.getByRole("button", { name: "Chat" }));
			const elsewhere = await requestCard(otherFile.title);
			fireEvent.click(within(elsewhere).getByRole("button", { name: "View" }));
			await waitFor(() =>
				expect(history.location.pathname).toMatch(
					new RegExp(`/bots/${growthDesk.handle}/chats/${CHAT_ID}$`),
				),
			);
			expect(history.location.search).toBe(`?message=${askedElsewhere.id}&file=${otherFile.id}`);
		});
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
		const field = await screen.findByRole("textbox", {
			name: `What ${growthDesk.name} should change`,
		});
		fireEvent.keyDown(field, { key: "Escape" });
		expect(close).not.toHaveBeenCalled();
		expect(field.isConnected).toBe(false);
		fireEvent.keyDown(editor.view.dom, { key: "Escape" });
		expect(close).toHaveBeenCalledOnce();
	});

	it("waits for the live content and falls back to the saved version if the server refuses the member", async () => {
		const closed = vi.spyOn(HocuspocusProvider.prototype, "onClose");
		openStage(file.id);
		// Checked together, as the server's refusal can arrive as soon as a wait ends.
		await waitFor(() => {
			expect(screen.getByText("Opening editor")).toBeDefined();
			expect(screen.queryByText("Ship on Friday, as version 2 has it.")).toBeNull();
			expect(document.querySelector("[contenteditable]")).toBeNull();
		});
		await waitFor(() => expect(closed).toHaveBeenCalled());
		expect(await screen.findByText("Ship on Friday, as version 2 has it.")).toBeDefined();
		expect(await exportMarkdown()).toEqual({ name: "Launch plan.md", text: file.content });
	});

	it("sends a restored phone draft to its original chat after the file is reopened from another chat", async () => {
		const sent = vi
			.spyOn(client.api.files, "requestEdit")
			.mockReturnValue(Effect.succeed({ id: "request", chatId: CHAT_ID } as Message));
		vi.spyOn(client.api.events, "reportTyping").mockReturnValue(Effect.void);
		const fileId = "0199a3a0-0000-7000-8000-0000000000e5";
		const stage = openStage(fileId, { chatId: null, lastEditChatId: CHAT_ID });
		fireEvent.click(await screen.findByRole("button", { name: "Chat" }));
		const name = `Message ${growthDesk.name} about this file`;
		const composer = await screen.findByRole("textbox", { name });
		composer.textContent = "Shorten the introduction";
		fireEvent.input(composer);
		stage.unmount();
		openStage(fileId, { chatId: null, besideChat: projectChat(FEED_ID), lastEditChatId: FEED_ID });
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

	it("defaults to a new chat when the last edit chat is resolved and offers only open chats", async () => {
		const chat = storyChatFor(growthDesk);
		const queries = withProjectChats(
			{ ...chat, id: CHAT_ID, title: "Planning", resolvedAt: at },
			{ ...chat, id: FEED_ID, title: "Release" },
		);
		openStage("0199a3a0-0000-7000-8000-0000000000b5", {
			chatId: null,
			lastEditChatId: CHAT_ID,
			queries,
		});
		await screen.findByText("Ship on Friday.");
		const field = await openRequest("Friday", growthDesk);
		const destination = screen.getByRole("combobox", { name: "Post in" });
		expect(destination).toHaveProperty("value", "");
		expect(
			within(destination)
				.getAllByRole("option")
				.map((option) => option.textContent),
		).toEqual(["New project chat", "Release"]);
		fireEvent.keyDown(field, { key: "Escape" });
		fireEvent.click(screen.getByRole("button", { name: "Chat" }));
		fireEvent.click(screen.getByRole("button", { name: "New chat, switch chat" }));
		const options = within(await screen.findByRole("menu", { name: "Switch chat" }));
		expect(options.getAllByRole("menuitemradio").map((option) => option.textContent)).toEqual([
			"Release",
		]);
	});

	it("keeps a run's chat the default when the file was last asked about there", async () => {
		const runChatId = "0199a3a0-0000-7000-8000-0000000007f1";
		const queries = withProjectChats({
			...storyChatFor(growthDesk),
			id: FEED_ID,
			title: "Release",
		});
		openStage("0199a3a0-0000-7000-8000-0000000000b5", {
			chatId: null,
			lastEditChatId: runChatId,
			queries,
		});
		await screen.findByText("Ship on Friday.");
		await openRequest("Friday", growthDesk);

		expect(screen.getByRole("combobox", { name: "Post in" })).toHaveProperty("value", runChatId);
	});

	it.each([null, CHAT_ID])("sends the instruction with its file from chat %s", async (chatId) => {
		stubAttachmentUploads();
		const send = vi
			.spyOn(client.api.files, "requestEdit")
			.mockReturnValue(Effect.succeed({ id: "request", chatId: CHAT_ID } as Message));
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
		const submit = screen.getByRole("button", { name: "Send message" });
		expect(submit).toHaveProperty("disabled", true);
		await waitFor(() =>
			expect(FakeRequest.made[0]?.url).toContain(
				`/projects/${growthDesk.defaultProjectId}/uploads`,
			),
		);
		expect(send).not.toHaveBeenCalled();
		const attachment = { id: FILE_ID, name: brief.name, contentType: brief.type, size: brief.size };
		await act(async () => FakeRequest.made[0]?.answer(201, attachment));
		fireEvent.click(submit);
		await waitFor(() =>
			expect(send.mock.calls[0]?.[0].payload).toMatchObject({
				chatId,
				instruction: "Use the brief for slide 2",
				attachments: [FILE_ID],
			}),
		);
		expect(send).toHaveBeenCalledOnce();
	});

	describe("while the first file chat message is sending", () => {
		async function sendFirstMessage(queries?: QueryClient) {
			const first = Promise.withResolvers<Message>();
			const sent = vi
				.spyOn(client.api.files, "requestEdit")
				.mockReturnValueOnce(Effect.promise(() => first.promise))
				.mockReturnValue(Effect.succeed({ id: "second", chatId: CHAT_ID } as Message));
			vi.spyOn(client.api.events, "reportTyping").mockReturnValue(Effect.void);
			const openFile = () =>
				openStage("0199a3a0-0000-7000-8000-0000000000e7", { chatId: null, queries });
			const stage = openFile();
			fireEvent.click(await screen.findByRole("button", { name: "Chat" }));
			const composer = screen.getByRole("textbox", {
				name: `Message ${growthDesk.name} about this file`,
			});
			function write(text: string) {
				composer.textContent = text;
				fireEvent.input(composer);
			}
			const submit = () => screen.getByRole("button", { name: "Send message" });
			write("Review the launch plan");
			fireEvent.click(submit());
			await waitFor(() => expect(sent.mock.calls[0]?.[0].payload.chatId).toBeNull());
			const posted = () =>
				act(async () => first.resolve({ id: "first", chatId: CHAT_ID } as Message));
			const loseResponse = () => act(async () => first.reject(new Error("Response lost")));
			return { sent, composer, write, submit, posted, loseResponse, stage, openFile };
		}

		it("sends text written meanwhile to the chat the first message started", async () => {
			const { sent, write, submit, posted } = await sendFirstMessage();
			write("Move the launch to Monday");
			await posted();
			await waitFor(() => expect(submit()).toHaveProperty("disabled", false));
			fireEvent.click(submit());
			await waitFor(() =>
				expect(sent.mock.calls[1]?.[0].payload).toMatchObject({
					chatId: CHAT_ID,
					instruction: "Move the launch to Monday",
				}),
			);
		});

		it("keeps a file attached while the first message starts a chat", async () => {
			stubAttachmentUploads();
			const { sent, composer, write, submit, posted } = await sendFirstMessage();
			const brief = new File(["Tuesday"], "brief.txt", { type: "text/plain" });
			fireEvent.paste(composer, { clipboardData: { files: [brief], types: ["Files"] } });
			expect(screen.getByRole("button", { name: "Remove brief.txt" })).toBeDefined();
			await posted();
			await waitFor(() =>
				expect(FakeRequest.made[0]?.url).toContain(
					`/projects/${growthDesk.defaultProjectId}/uploads`,
				),
			);
			await act(async () =>
				FakeRequest.made[0]?.answer(201, {
					id: FILE_ID,
					name: brief.name,
					contentType: brief.type,
					size: brief.size,
				}),
			);
			write("Use the new brief");
			await waitFor(() => expect(submit()).toHaveProperty("disabled", false));
			fireEvent.click(submit());
			await waitFor(() =>
				expect(sent.mock.calls[1]?.[0].payload).toMatchObject({
					chatId: CHAT_ID,
					instruction: "Use the new brief",
					attachments: [FILE_ID],
				}),
			);
		});

		it("retries the first request with its original key and keeps the follow-up in the resulting chat", async () => {
			const { sent, write, submit, loseResponse } = await sendFirstMessage();
			write("Move the launch to Monday");
			await loseResponse();
			fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
			await waitFor(() => expect(sent.mock.calls[1]?.[0]).toEqual(sent.mock.calls[0]?.[0]));
			await waitFor(() => expect(submit()).toHaveProperty("disabled", false));
			fireEvent.click(submit());
			await waitFor(() =>
				expect(sent.mock.calls[2]?.[0].payload).toMatchObject({
					chatId: CHAT_ID,
					instruction: "Move the launch to Monday",
				}),
			);
		});

		it.each(["before", "after"])(
			"keeps the next message typed %s retrying the first post after reopening",
			async (when) => {
				const { sent, stage, openFile, loseResponse } = await sendFirstMessage();
				await loseResponse();
				stage.unmount();
				openFile();
				fireEvent.click(await screen.findByRole("button", { name: "Chat" }));
				const retry = Promise.withResolvers<Message>();
				sent.mockReturnValueOnce(Effect.promise(() => retry.promise));
				const retryButton = await screen.findByRole("button", { name: "Retry" });
				if (when === "after") fireEvent.click(retryButton);
				const composer = screen.getByRole("textbox", {
					name: `Message ${growthDesk.name} about this file`,
				});
				composer.textContent = "Move the launch to Monday";
				fireEvent.input(composer);
				if (when === "before") fireEvent.click(retryButton);
				await waitFor(() => expect(sent.mock.calls[1]?.[0]).toEqual(sent.mock.calls[0]?.[0]));
				await act(async () => retry.resolve({ id: "first", chatId: CHAT_ID } as Message));
				const submit = screen.getByRole("button", { name: "Send message" });
				await waitFor(() => expect(submit).toHaveProperty("disabled", false));
				fireEvent.click(submit);
				await waitFor(() =>
					expect(sent.mock.calls[2]?.[0].payload).toMatchObject({
						chatId: CHAT_ID,
						instruction: "Move the launch to Monday",
					}),
				);
			},
		);

		it.each(["before", "after"])(
			"restores the follow-up when the file reopens %s the first response",
			async (when) => {
				const { sent, write, posted, stage, openFile } = await sendFirstMessage();
				write("Move the launch to Monday");
				stage.unmount();
				if (when === "after") await posted();
				openFile();
				fireEvent.click(await screen.findByRole("button", { name: "Chat" }));
				const composer = screen.getByRole("textbox", {
					name: `Message ${growthDesk.name} about this file`,
				});
				expect(composer.textContent).toBe("Move the launch to Monday");
				if (when === "before") await posted();
				const submit = screen.getByRole("button", { name: "Send message" });
				await waitFor(() => expect(submit).toHaveProperty("disabled", false));
				fireEvent.click(submit);
				await waitFor(() =>
					expect(sent.mock.calls[1]?.[0].payload).toMatchObject({
						chatId: CHAT_ID,
						instruction: "Move the launch to Monday",
					}),
				);
			},
		);

		it("sends a follow-up first written after reopening the file to its pending chat", async () => {
			const { sent, posted, stage, openFile } = await sendFirstMessage();
			stage.unmount();
			openFile();
			fireEvent.click(await screen.findByRole("button", { name: "Chat" }));
			const composer = screen.getByRole("textbox", {
				name: `Message ${growthDesk.name} about this file`,
			});
			composer.textContent = "Move the launch to Monday";
			fireEvent.input(composer);
			await posted();
			const submit = screen.getByRole("button", { name: "Send message" });
			await waitFor(() => expect(submit).toHaveProperty("disabled", false));
			fireEvent.click(submit);
			await waitFor(() =>
				expect(sent.mock.calls[1]?.[0].payload).toMatchObject({
					chatId: CHAT_ID,
					instruction: "Move the launch to Monday",
				}),
			);
		});

		it("keeps a chat chosen after the first request failed when that request is retried", async () => {
			const queries = new QueryClient();
			queries.setQueryData(projectChatsKey(storyWorkspace.id, growthDesk.defaultProjectId), {
				chats: [listedChat({ ...storyChatFor(growthDesk), id: FEED_ID, title: "Release" })],
				automations: [],
			});
			const { sent, write, submit, loseResponse } = await sendFirstMessage(queries);
			await loseResponse();
			const retry = await screen.findByRole("button", { name: "Retry" });
			fireEvent.click(screen.getByRole("button", { name: "New chat, switch chat" }));
			fireEvent.click(await screen.findByRole("menuitemradio", { name: "Release" }));
			fireEvent.click(retry);
			await waitFor(() => expect(sent.mock.calls[1]?.[0]).toEqual(sent.mock.calls[0]?.[0]));
			write("Publish the release notes");
			await waitFor(() => expect(submit()).toHaveProperty("disabled", false));
			fireEvent.click(submit());
			await waitFor(() =>
				expect(sent.mock.calls[2]?.[0].payload).toMatchObject({
					chatId: FEED_ID,
					instruction: "Publish the release notes",
				}),
			);
		});
	});

	describe("files waiting in the file chat", () => {
		const fieldName = { name: `Message ${growthDesk.name} about this file` };
		const firstFile = new File(["Monday"], "plan.txt", { type: "text/plain" });
		const nextFile = new File(["Tuesday"], "dates.txt", { type: "text/plain" });
		const nextFileId = "0199a3a0-0000-7000-8000-0000000000f2";
		const compose = () => screen.getByRole("textbox", fieldName);
		const submit = () => screen.getByRole("button", { name: "Send message" });
		const attach = (file: File) =>
			fireEvent.paste(compose(), { clipboardData: { files: [file], types: ["Files"] } });
		function write(text: string) {
			compose().textContent = text;
			fireEvent.input(compose());
		}
		async function upload(file: File, id: string) {
			const request = FakeRequest.made.find((request) => request.body === file);
			expect(request?.url).toContain(`/projects/${growthDesk.defaultProjectId}/uploads`);
			await act(async () =>
				request?.answer(201, { id, name: file.name, contentType: file.type, size: file.size }),
			);
		}
		beforeEach(() => {
			stubAttachmentUploads();
			vi.spyOn(client.api.events, "reportTyping").mockReturnValue(Effect.void);
			vi.spyOn(client.api.chats, "removeFile").mockReturnValue(Effect.void);
		});

		it("keeps an attachment addressed to its chat when a request posts in another", async () => {
			const chat = storyChatFor(growthDesk);
			const queries = withProjectChats(
				{ ...chat, id: CHAT_ID, title: "Launch" },
				{ ...chat, id: FEED_ID, title: "Release" },
			);
			const sent = vi
				.spyOn(client.api.files, "requestEdit")
				.mockReturnValueOnce(Effect.succeed({ id: "other", chatId: FEED_ID } as Message))
				.mockReturnValue(Effect.succeed({ id: "next", chatId: CHAT_ID } as Message));
			openStage("0199a3a0-0000-7000-8000-0000000001e1", {
				chatId: null,
				lastEditChatId: CHAT_ID,
				queries,
			});
			fireEvent.click(await screen.findByRole("button", { name: "Chat" }));
			attach(firstFile);
			await upload(firstFile, FILE_ID);
			fireEvent.click(screen.getByRole("button", { name: "Hide chat" }));
			const field = await openRequest("Friday", growthDesk);
			fireEvent.change(screen.getByRole("combobox", { name: "Post in" }), {
				target: { value: FEED_ID },
			});
			fireEvent.change(field, { target: { value: "Revise the heading" } });
			fireEvent.keyDown(field, { key: "Enter" });
			await waitFor(() => expect(sent.mock.calls[0]?.[0].payload.chatId).toBe(FEED_ID));
			await screen.findByRole("button", { name: "Remove plan.txt" });
			write("Use the attached plan");
			await waitFor(() => expect(submit()).toHaveProperty("disabled", false));
			fireEvent.click(submit());
			await waitFor(() =>
				expect(sent.mock.calls[1]?.[0].payload).toMatchObject({
					chatId: CHAT_ID,
					attachments: [FILE_ID],
				}),
			);
		});

		it("sends the same uploads on retry and keeps a later attachment for the next message", async () => {
			const sent = vi
				.spyOn(client.api.files, "requestEdit")
				.mockReturnValueOnce(Effect.die(new Error("Response lost")))
				.mockReturnValue(Effect.succeed({ id: "request", chatId: CHAT_ID } as Message));
			openStage("0199a3a0-0000-7000-8000-0000000001e2", { chatId: null });
			fireEvent.click(await screen.findByRole("button", { name: "Chat" }));
			attach(firstFile);
			write("Review the plan");
			await upload(firstFile, FILE_ID);
			fireEvent.click(submit());
			const retry = await screen.findByRole("button", { name: "Retry" });
			expect(sent.mock.calls[0]?.[0].payload).toMatchObject({
				instruction: "Review the plan",
				chatId: null,
				attachments: [FILE_ID],
			});
			attach(nextFile);
			await upload(nextFile, nextFileId);
			write("Use the revised dates");
			fireEvent.click(retry);
			await waitFor(() => expect(sent.mock.calls[1]?.[0]).toEqual(sent.mock.calls[0]?.[0]));
			await waitFor(() => expect(submit()).toHaveProperty("disabled", false));
			fireEvent.click(submit());
			await waitFor(() =>
				expect(sent.mock.calls[2]?.[0].payload).toMatchObject({
					instruction: "Use the revised dates",
					chatId: CHAT_ID,
					attachments: [nextFileId],
				}),
			);
			expect(FakeRequest.made).toHaveLength(2);
		});
	});

	it("waits for the panel's first chat before sending a second request from selected text", async () => {
		const first = Promise.withResolvers<Message>();
		const sent = vi
			.spyOn(client.api.files, "requestEdit")
			.mockReturnValueOnce(Effect.promise(() => first.promise))
			.mockReturnValue(Effect.succeed({ id: "second", chatId: CHAT_ID } as Message));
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

	it("says who is at work in the file's chat in one place: under its composer, or on the page while it is closed", async () => {
		const asked = chatAtWork();
		const chats = vi.spyOn(client.api.chats, "get").mockReturnValue(Effect.succeed(asked));
		const events = chatEvents();
		vi.spyOn(client.events, "chat").mockReturnValue(events.stream);
		openStage("0199a3a0-0000-7000-8000-0000000000e7");
		const atWork = { name: `${growthDesk.name} is typing` };
		const typing = () => screen.getAllByRole("status", { name: /typing/ });

		// The request is posted and its turn queued, with no reply begun: the chat is closed, so the page says so.
		expect(await screen.findByRole("status", atWork)).toBeDefined();
		fireEvent.click(screen.getByRole("button", { name: "Chat" }));
		const chat = within(await screen.findByRole("complementary", { name: "File chat" }));
		expect(typing()).toEqual([await chat.findByRole("status", atWork)]);

		// A member writing in the chat is said there, but not on the page, where they would seem to type in the file.
		const juno = testMember({ id: "0199a3a0-0000-7000-8000-0000000000f8", name: "Juno" });
		events.emit(streamEvent("member.typing", { chatId: CHAT_ID, member: juno }));
		const both = await chat.findByRole("status", {
			name: `${growthDesk.name} and Juno are typing`,
		});
		expect(typing()).toEqual([both]);
		fireEvent.click(screen.getByRole("button", { name: "Hide chat" }));
		expect(typing()).toEqual([screen.getByRole("status", atWork)]);

		const reply = storyMessage({
			id: "02",
			chatId: CHAT_ID,
			by: growthDesk,
			text: "Done.",
			at: asked.chat.createdAt,
		});
		chats.mockReturnValue(
			Effect.succeed({
				...asked,
				chat: { ...asked.chat, working: false },
				messages: [...asked.messages, reply],
			}),
		);
		events.emit(streamEvent("turn.completed", { chatId: CHAT_ID }));
		await waitFor(() => expect(screen.queryByRole("status", atWork)).toBeNull());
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
					<SessionContext value={{ user: storyMember, error: undefined, refresh: async () => {} }}>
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
		expect(await screen.findByText("File not found")).toBeDefined();
		expect(editor.isDestroyed).toBe(true);
	});

	describe("with the bots' suggestions listed in its chat", () => {
		const SUGGESTIONS = { name: "Suggested changes to this file" };
		const PLANNERS = { name: "Suggestion from Planner" };
		const byPlanner = (unique: string) =>
			suggestionId(unique, { kind: "bot", botId: PLANNER_ID, name: "Planner" });

		/** Opens the stage on `fileId` with its chat over the editor, as a phone shows it, and answers the chat. */
		async function openChat(fileId: string, kind: LiveFileKind = "markdown") {
			vi.spyOn(client.api.events, "reportTyping").mockReturnValue(Effect.void);
			openStage(fileId, { kind });
			fireEvent.click(await screen.findByRole("button", { name: "Chat" }));
			return within(await screen.findByRole("complementary", { name: "File chat" }));
		}

		it("accepts and undoes a document's suggestions from the chat, leaving members' to the editor", async () => {
			const fileId = "0199a3a0-0000-7000-8000-0000000005a1";
			await suggest(fileId, { suggestionId: byPlanner("s1"), before: "Ship", after: "Launch" });
			await suggest(fileId, { suggestionId: byPlanner("s2"), before: "Friday", after: "Monday" });
			await suggest(fileId, {
				suggestionId: suggestionId("s3", { kind: "member", memberId: storyMember.id, name: "Kim" }),
				before: "plan",
				after: "brief",
			});
			const chat = await openChat(fileId);

			const listed = within(await chat.findByRole("region", SUGGESTIONS));
			const [ship, friday, ...others] = listed.getAllByRole("group");
			if (!ship || !friday) throw new Error("The chat lists fewer than the bot's two suggestions");
			expect(others).toEqual([]);
			expect(ship.textContent).toContain("Planner changed “Ship” to “Launch”.");
			expect(friday.textContent).toContain("Planner changed “Friday” to “Monday”.");
			fireEvent.click(within(ship).getByRole("button", { name: "Accept" }));
			fireEvent.click(within(friday).getByRole("button", { name: "Undo" }));

			await waitFor(() => expect(chat.queryByRole("region", SUGGESTIONS)).toBeNull());
			await waitFor(async () =>
				expect(await answerTo(fileId, "text")).toEqual({
					text: expect.stringContaining("\nLaunch on Friday."),
				}),
			);
			expect(screen.getByRole("group", { name: "Suggestion from Kim" })).toBeDefined();
		});

		it("shows a suggestion on another slide of a deck, and settles it from there", async () => {
			const fileId = "0199a3a0-0000-7000-8000-0000000000d4";
			await suggest(fileId, { suggestionId: byPlanner("s1"), before: "review", after: "recap" });
			await suggest(fileId, { suggestionId: byPlanner("s2"), before: "Friday", after: "Monday" });
			let chat = await openChat(fileId, "slides");
			const current = screen.getByRole("region", { name: "Current slide" });
			expect(within(current).getByRole("heading", { name: /Launch review/ })).toBeDefined();

			const listed = within(await chat.findByRole("region", SUGGESTIONS));
			const [, onGoals] = listed.getAllByRole("group", PLANNERS);
			if (!onGoals) throw new Error("The chat lists no suggestion on the second slide");
			expect(onGoals.textContent).toContain("Planner changed “Friday” to “Monday”.");
			fireEvent.click(within(onGoals).getByRole("button", { name: "Slide 2" }));
			// The chat makes way for the editor, which shows the slide.
			expect(screen.queryByRole("complementary", { name: "File chat" })).toBeNull();
			expect(await within(current).findByRole("heading", { name: "Goals" })).toBeDefined();

			fireEvent.click(screen.getByRole("button", { name: "Chat" }));
			chat = within(await screen.findByRole("complementary", { name: "File chat" }));
			const [onTitle, onGoalsAgain] = await chat.findAllByRole("group", PLANNERS);
			if (!onTitle || !onGoalsAgain) throw new Error("The chat lost a suggestion");
			expect(within(onTitle).getByRole("button", { name: "Slide 1" })).toBeDefined();
			fireEvent.click(within(onGoalsAgain).getByRole("button", { name: "Accept" }));
			// The first slide's, off the stage now, is undone all the same.
			fireEvent.click(within(onTitle).getByRole("button", { name: "Undo" }));

			await waitFor(() => expect(chat.queryByRole("region", SUGGESTIONS)).toBeNull());
			await waitFor(async () => {
				const { text } = (await answerTo(fileId, "text")) as { text: string };
				expect(text).toContain("Launch review");
				expect(text).toContain("Ship on Monday");
				expect(text).not.toMatch(/recap|Friday/);
			});
		});

		it("follows the live document: a suggestion settled elsewhere leaves the chat, and every one does once the editor stops", async () => {
			const fileId = "0199a3a0-0000-7000-8000-0000000005a2";
			await suggest(fileId, { suggestionId: byPlanner("s1"), before: "Friday", after: "Monday" });
			const chat = await openChat(fileId);
			expect(await chat.findByRole("group", PLANNERS)).toBeDefined();

			// Somebody else accepts it, as the document then holds it.
			api.send({ fileId, ask: "rewrite", markdown: "# Launch plan\n\nShip on Monday." });
			await waitFor(() => expect(chat.queryByRole("region", SUGGESTIONS)).toBeNull());

			await suggest(fileId, { suggestionId: byPlanner("s2"), before: "Monday", after: "Tuesday" });
			expect(await chat.findByRole("group", PLANNERS)).toBeDefined();
			// Somebody on a newer version of the app adds a block this editor has no node for.
			api.send({ fileId, ask: "unknown block" });
			await waitFor(() => expect(chat.queryByRole("region", SUGGESTIONS)).toBeNull());
			expect(screen.getByText("Tuesday")).toBeDefined();
		});

		it("lists nothing for a viewer, who may not accept or undo", async () => {
			const fileId = "0199a3a0-0000-7000-8000-0000000000f2";
			await suggest(fileId, { suggestionId: byPlanner("s1"), before: "Friday", after: "Monday" });
			openStage(fileId, { chatId: null, lastEditChatId: CHAT_ID });
			expect(await screen.findByText("Monday")).toBeDefined();
			fireEvent.click(screen.getByRole("button", { name: "Chat" }));
			const chat = within(await screen.findByRole("complementary", { name: "File chat" }));
			expect(await chat.findByRole("heading", { name: "Launch" })).toBeDefined();
			expect(chat.queryByRole("region", SUGGESTIONS)).toBeNull();
			expect(screen.queryByRole("button", { name: "Accept" })).toBeNull();
		});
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

	/** Waits for the request to be posted, when the page stops saying it is sending it. */
	const posted = () => waitFor(() => expect(screen.queryByText("Sending…")).toBeNull());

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

	describe("quoting the accepted text", () => {
		const bot = { ...plannerIdentity, chatId: CHAT_ID };
		const proposal = suggestionId("quote", { kind: "bot", botId: PLANNER_ID, name: bot.name });

		function submit(field: HTMLElement) {
			fireEvent.change(field, { target: { value: "Clarify the date" } });
			fireEvent.keyDown(field, { key: "Enter" });
		}

		it("quotes a pending replacement and its paragraph and heading as the bot reads them", async () => {
			const fileId = "0199a3a0-0000-7000-8000-0000000007a1";
			await editing(fileId, bot);
			const editor = editorOf(screen.getByText("Ship on Friday."));
			await suggest(fileId, { suggestionId: proposal, before: "plan", after: "brief" });
			await suggest(fileId, { suggestionId: proposal, before: "Friday", after: "Monday" });
			await waitFor(() => expect(positionOf(editor, "Monday")).toBeGreaterThan(0));
			submit(await openRequestForRange(editor, "Friday", "Monday", bot));
			await posted();
			const { message } = sentRequest().payload;
			expect(message).toContain('Where: under the heading "Launch plan".');
			expect(message).toContain("The text I selected:\n\n> Friday\n\n");
			expect(message).toContain("The paragraph it is in:\n\n> Ship on Friday.\n\n");
		});

		it("quotes the accepted slide number and heading when suggested slides precede the selection", async () => {
			const fileId = "0199a3a0-0000-7000-8000-0000000000d5";
			render(
				<TooltipProvider>
					<LiveDeckOn fileId={fileId} bot={bot} />
				</TooltipProvider>,
			);
			const slide = within(await screen.findByRole("region", { name: "Current slide" }));
			fireEvent.click(await slide.findByRole("button", { name: "Next slide" }));
			const editor = editorOf(await slide.findByRole("heading", { name: "Goals" }));
			await suggest(fileId, { suggestionId: proposal, before: "Goals", after: "Targets" });
			await suggest(fileId, { suggestionId: proposal, before: "Friday", after: "Monday" });
			await waitFor(() => expect(positionOf(editor, "Monday")).toBeGreaterThan(0));
			act(() => {
				editor.view.dispatch(
					editor.state.tr.addNodeMark(0, editor.schema.mark(SUGGESTED_INSERTION, { id: proposal })),
				);
			});
			submit(await openRequestForRange(editor, "Friday", "Monday", bot));
			await posted();
			const { message } = sentRequest().payload;
			expect(message).toContain('Where: on slide 1, under the heading "Goals".');
			expect(message).toContain("The text I selected:\n\n> Friday\n\n");
			expect(message).toContain("The paragraph it is in:\n\n> Ship on Friday\n\n");
		});

		it("refreshes the selection and its context after remote and local edits", async () => {
			const fileId = "0199a3a0-0000-7000-8000-0000000007a2";
			await editing(fileId, bot);
			const editor = editorOf(screen.getByText("Ship on Friday."));
			const field = await openRequest("on Friday", bot);
			api.send({ fileId, ask: "rewrite", markdown: "# Release\n\nWe ship on Friday." });
			await screen.findByText("We ship on Friday.");
			act(() => {
				editor.view.dispatch(editor.state.tr.insertText("early ", positionOf(editor, "on Friday")));
				editor.view.dispatch(editor.state.tr.insertText("Black ", positionOf(editor, "Friday")));
			});
			submit(field);
			await posted();
			const { message } = sentRequest().payload;
			expect(message).toContain('Where: under the heading "Release".');
			expect(message).toContain("The text I selected:\n\n> on Black Friday\n\n");
			expect(message).toContain("The paragraph it is in:\n\n> We ship early on Black Friday.\n\n");
		});

		it.each([
			{
				destination: "chosen",
				chosenChat: FEED_ID,
				fileId: "0199a3a0-0000-7000-8000-0000000007a3",
			},
			{
				destination: "newly opened",
				chosenChat: undefined,
				fileId: "0199a3a0-0000-7000-8000-0000000007a7",
			},
		])(
			"sends the instruction to the $destination chat after reselecting words another member replaced",
			async ({ chosenChat, fileId }) => {
				const planner = {
					...bot,
					chatId: null,
					chats: [listedChat({ ...storyChatFor(growthDesk), id: FEED_ID, title: "Release" })],
				};
				const view = renderEditor({ fileId, bot: planner });
				await screen.findByText("Ship on Friday.");
				const field = await openRequest("Friday", bot);
				if (chosenChat) {
					fireEvent.change(screen.getByRole("combobox", { name: "Post in" }), {
						target: { value: chosenChat },
					});
				}
				api.send({
					fileId,
					ask: "rewrite",
					markdown: "# Launch plan\n\nShip on Monday.\n\nDiscuss Friday.",
				});
				const paragraph = await screen.findByText("Ship on Monday.");
				submit(field);
				expect(await screen.findByRole("alert")).toHaveProperty(
					"textContent",
					expect.stringContaining("Select the text again"),
				);
				expect(sent).not.toHaveBeenCalled();
				fireEvent.change(field, { target: { value: "Clarify the new date" } });
				fireEvent.pointerDown(paragraph);
				fireEvent.pointerUp(paragraph);
				view.rerender(
					<TooltipProvider>
						<LiveDocumentOn fileId={fileId} bot={{ ...planner, chatId: CHAT_ID }} />
					</TooltipProvider>,
				);
				const retry = await openRequest("Monday", bot);
				expect(retry).toHaveProperty("value", "Clarify the new date");
				expect(screen.getByRole("combobox", { name: "Post in" })).toHaveProperty(
					"value",
					chosenChat ?? CHAT_ID,
				);
				fireEvent.keyDown(retry, { key: "Enter" });
				await posted();
				expect(sentRequest().payload).toMatchObject({
					chatId: chosenChat ?? CHAT_ID,
					instruction: "Clarify the new date",
					message: expect.stringContaining("The text I selected:\n\n> Monday\n\n"),
				});
				expect(await openRequest("Discuss", bot)).toHaveProperty("value", "");
				expect(screen.getByRole("combobox", { name: "Post in" })).toHaveProperty("value", CHAT_ID);
			},
		);

		it("refuses a replaced paragraph selected between the end and start of its neighbours", async () => {
			const fileId = "0199a3a0-0000-7000-8000-0000000007a6";
			await editing(fileId, bot);
			const editor = editorOf(screen.getByText("Ship on Friday."));
			editor.commands.setContent("<p>Before</p><p>Friday</p><p>After</p>");
			editor
				.chain()
				.focus()
				.setTextSelection({
					from: positionOf(editor, "Before") + "Before".length,
					to: positionOf(editor, "After"),
				})
				.run();
			const field = await editSelectedText(bot);
			api.send({ fileId, ask: "rewrite", markdown: "Before\n\nNoon\n\nAfter" });
			await screen.findByText("Noon");
			submit(field);
			expect(sent).not.toHaveBeenCalled();
			expect(screen.getByRole("alert").textContent).toContain("Select the text again");
		});

		it("keeps a selection containing only a proposed insertion from becoming a request to write on an empty line", async () => {
			const fileId = "0199a3a0-0000-7000-8000-0000000007a4";
			await editing(fileId, bot);
			const editor = editorOf(screen.getByText("Ship on Friday."));
			await suggest(fileId, { suggestionId: proposal, before: "Friday", after: "Monday" });
			await waitFor(() => expect(positionOf(editor, "Monday")).toBeGreaterThan(0));
			const field = await openRequestForRange(editor, "Monday", "Monday", bot);
			submit(field);
			expect(await screen.findByRole("alert")).toHaveProperty(
				"textContent",
				expect.stringContaining("suggestion"),
			);
			expect(sent).not.toHaveBeenCalled();
			fireEvent.keyDown(field, { key: "Escape" });
			expect(await openRequestForRange(editor, "Friday", "Friday", bot)).toHaveProperty(
				"value",
				"",
			);
		});

		it("locates an empty line by the preceding accepted paragraph at send", async () => {
			const fileId = "0199a3a0-0000-7000-8000-0000000007a5";
			await editing(fileId, bot);
			const editor = editorOf(screen.getByText("Ship on Friday."));
			await suggest(fileId, { suggestionId: proposal, before: "Friday", after: "Monday" });
			await waitFor(() => expect(positionOf(editor, "Monday")).toBeGreaterThan(0));
			act(() => {
				editor.chain().focus("end").splitBlock().insertContent("/").run();
			});
			fireEvent.click(await screen.findByRole("option", { name: "Write with bot" }));
			const field = await screen.findByRole("textbox", { name: "What Planner should write" });
			act(() => {
				const verb = positionOf(editor, "Ship");
				editor.view.dispatch(editor.state.tr.insertText("Launch", verb, verb + "Ship".length));
			});
			submit(field);
			await posted();
			expect(sentRequest().payload.message).toContain(
				"I am on an empty line right after this text:\n\n> Launch on Friday.\n\n",
			);
		});
	});

	it("sends the instruction and an explicit recipient together", async () => {
		const fileIdAsked = "0199a3a0-0000-7000-8000-0000000000a1";
		const planner: AskedBot = {
			...plannerIdentity,
			chatId: FEED_ID,
		};
		await editing(fileIdAsked, planner);

		await askAbout("Friday", planner, "Make it Monday");

		expect(screen.getByText("Sending…")).toBeDefined();
		await posted();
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
	});

	it("keeps incidental mentions in selected text and addresses only the chosen bot", async () => {
		const fileId = "0199a3a0-0000-7000-8000-0000000000a6";
		const planner = { ...plannerIdentity, chatId: CHAT_ID };
		await editing(fileId, planner);
		const editor = editorOf(screen.getByText("Ship on Friday."));
		editor.commands.setContent("<p>Ask @reviewer about Friday.</p>");
		await askAbout("@reviewer", planner, "Change the name");
		await posted();
		expect(sentRequest().payload).toMatchObject({
			botId: PLANNER_ID,
			message: expect.stringContaining("> @reviewer"),
		});
	});

	it("chooses the destination chat when sending an edit request from a project file", async () => {
		const bot = {
			...plannerIdentity,
			isCreator: false,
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
		await posted();
		expect(sentRequest().payload).toMatchObject({
			chatId: FEED_ID,
			botId: PLANNER_ID,
			instruction: "Move to Monday",
		});
	});

	it("starts a chat on send and keeps the project file open for the suggestion", async () => {
		const bot = {
			...plannerIdentity,
			isCreator: false,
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
		await posted();
		expect(sentRequest().payload).toMatchObject({
			chatId: null,
			botId: PLANNER_ID,
			instruction: "Move to Monday",
		});
		await waitFor(() => expect(bot.onPosted).toHaveBeenCalledOnce());
	});

	it("omits oversized surrounding context and refuses an oversized selection before sending", async () => {
		const fileId = "0199a3a0-0000-7000-8000-0000000000a7";
		const planner = { ...plannerIdentity, chatId: CHAT_ID };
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
		await posted();
		expect(sentRequest().payload.message).toContain("> Friday");
		expect(sentRequest().payload.message.length).toBeLessThanOrEqual(MESSAGE_MAX_LENGTH);
	});

	it("mentions nobody when the bot that answers is the one the chat's floor picks", async () => {
		const fileIdAsked = "0199a3a0-0000-7000-8000-0000000000a2";
		const lead: AskedBot = {
			...askedGrowthDesk,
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
		const planner = { ...plannerIdentity, chatId: CHAT_ID };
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
			...plannerIdentity,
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
		await waitFor(() => expect(screen.queryByRole("button", { name: "Retry" })).toBeNull());
		expect(sent.mock.calls).toHaveLength(2);
		expect(sent.mock.calls[1]).toEqual(sent.mock.calls[0]);
	});
});

/** A chat's events as the stage follows them, sent one by one with `emit`. */
function chatEvents() {
	const waiting: StreamEvent[] = [];
	let wake = () => {};
	let closed = false;
	return {
		stream: {
			close() {
				closed = true;
				wake();
			},
			async *[Symbol.asyncIterator]() {
				while (!closed) {
					const event = waiting.shift();
					if (event) yield event;
					else
						await new Promise<void>((resolve) => {
							wake = resolve;
						});
				}
			},
		},
		emit(event: StreamEvent) {
			waiting.push(event);
			wake();
		},
	};
}

/** The file's chat once a member's request in it has started the bot's turn, and before its reply has. */
function chatAtWork(): ChatDetails {
	const asked = chatDetails();
	const request = storyMessage({
		id: "01",
		chatId: CHAT_ID,
		by: "you",
		text: "Fix it",
		at: asked.chat.createdAt,
	});
	return { ...asked, chat: { ...asked.chat, working: true }, messages: [request] };
}

/** Sam's edit request for `fileId` in the file's chat. */
function editRequest(id: string, fileId: string, instruction: string): Message {
	const content = `@${growthDesk.handle} Please edit the document (file ${fileId}).\n\nWhat to change: ${instruction}`;
	return {
		id,
		chatId: CHAT_ID,
		author: {
			kind: "member",
			id: SAM.id,
			name: SAM.name,
			email: SAM.email,
			handle: "sam",
			image: null,
		},
		status: "complete",
		parts: [{ type: "text", text: content }],
		content,
		fileEdit: { fileId, botId: growthDesk.id, instruction },
		createdAt: "2026-09-18T08:00:00.000Z",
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

const importedId = "0199a3a0-0000-7000-8000-000000000a3a";
const directory = `/test/bots/${growthDesk.handle}/files`;

function showFilesPage(fileId = importedId) {
	stubAttachmentUploads();
	const at = "2026-09-18T08:00:00.000Z";
	let created: OpenedFile | undefined;
	let kind: LiveFileKind;
	vi.spyOn(client.api.files, "create").mockImplementation(({ payload }) => {
		const picked = FakeRequest.made[0]?.body as File;
		if (payload.kind === "upload") throw new Error("Expected an editable import");
		kind = payload.kind;
		if (payload.uploadId !== fileId) throw new Error("Missing original");
		created = {
			id: fileId,
			kind: "upload",
			title: picked.name,
			chatId: null,
			createdBy: null,
			createdAt: at,
			updatedAt: at,
			version: 1,
			original: { name: picked.name, contentType: picked.type, size: picked.size },
			shownVersion: { number: 1, author: null, createdAt: at },
		};
		return Effect.succeed({ fileId });
	});
	vi.spyOn(client.api.files, "importUpload").mockImplementation(({ payload }) =>
		Effect.promise(async () => {
			if (created?.kind !== "upload") throw new Error("Already imported");
			const { content } = payload;
			const ready = once(api, "message");
			api.send({
				fileId,
				ask: "import",
				document: liveDocumentFromText(kind, content, new DOMParser()).toJSON(),
			});
			await ready;
			created = {
				...created,
				kind,
				content,
				title: created.title.replace(/\.\w+$/, ""),
				version: 2,
				shownVersion: { number: 2, author: null, createdAt: at },
			};
		}),
	);
	vi.spyOn(client.api.files, "listInProject").mockImplementation(() =>
		Effect.succeed(created ? [created] : []),
	);
	vi.spyOn(client.api.files, "get").mockImplementation(({ params }) =>
		created?.id === params.fileId
			? Effect.succeed(created)
			: Effect.die(new Error(`Unexpected file ${params.fileId}`)),
	);
	vi.spyOn(client.api.files, "versions").mockReturnValue(Effect.succeed([]));
	vi.spyOn(client.api.workspaces, "list").mockReturnValue(Effect.succeed([]));

	const owner = { bot: growthDesk };
	const history = createMemoryHistory({ initialEntries: [directory] });
	const root = createRootRoute();
	const list = createRoute({
		getParentRoute: () => root,
		path: "/$workspace/bots/$bot/files",
		component: () => <FilesPage owner={owner} />,
	});
	const file = createRoute({
		getParentRoute: () => root,
		path: "/$workspace/bots/$bot/files/$file",
		component: () => <FilesPage owner={owner} selectedId={file.useParams().file} />,
	});
	const router = createRouter({ routeTree: root.addChildren([list, file]), history });
	render(
		<QueryClientProvider
			client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
		>
			<TooltipProvider>
				<ToastProvider>
					<SessionContext value={{ user: storyMember, error: undefined, refresh: async () => {} }}>
						<RouterProvider router={router} />
					</SessionContext>
				</ToastProvider>
			</TooltipProvider>
		</QueryClientProvider>,
	);
	return { history };
}

/** Picks `picked` with Import, in the Files page's New file menu. */
async function pick(picked: File, fileId = importedId) {
	fireEvent.click(await screen.findByRole("button", { name: "New file" }));
	fireEvent.click(await screen.findByRole("menuitem", { name: "Import" }));
	fireEvent.change(screen.getByLabelText("Word, PowerPoint or Markdown file"), {
		target: { files: [picked] },
	});
	FakeRequest.made[0]?.answer(201, {
		id: fileId,
		name: picked.name,
		contentType: "application/octet-stream",
		size: picked.size,
	});
}
describe("importing from the Files page", () => {
	const fileId = importedId;

	it("imports a Word file once into a new document named after it", async () => {
		const { history } = showFilesPage();
		const source = new WordDocument({
			sections: [{ children: [new Paragraph("Ship on Friday.")] }],
		});
		const picked = new File([await Packer.toArrayBuffer(source)], "Launch notes.docx");

		await pick(picked);

		const editor = await screen.findByRole("textbox", { name: "Launch notes" });
		await within(editor).findByText("Ship on Friday.");
		await within(await screen.findByRole("dialog", { name: picked.name })).findByText("Imported");
		expect(history.location.pathname).toBe(`${directory}/${fileId}`);

		await act(() => history.back());
		await screen.findByRole("heading", { name: "Files" });
		await act(() => history.forward());
		const reopened = await screen.findByRole("textbox", { name: "Launch notes" });
		await within(reopened).findByText("Ship on Friday.");
		expect(FakeRequest.made).toHaveLength(1);
	});

	it("keeps the original available when the picked file can't be read", async () => {
		showFilesPage();
		await pick(new File(["Not a Word document"], "Launch notes.docx"));
		await screen.findAllByText(/Couldn't read this file as a Word document/);
		expect(screen.getByRole("link", { name: "Download original" }).getAttribute("href")).toContain(
			`/files/${fileId}/original`,
		);
		expect(screen.getByRole("button", { name: "Edit" })).toBeDefined();
	});
});

describe("importing a Word file", () => {
	/** The address the document keeps an image of `fileId`'s by, as a pattern. */
	const keptBy = (fileId: string) => `/api/files/${fileId}/images/[0-9a-f]{64}`;

	it("brings in everything the document holds, keeping the image, and leaves out the rest", async () => {
		const fileId = "0199a3a0-0000-7000-8000-000000000004";
		showFilesPage(fileId);
		const source = await wordImportTestFile();

		await pick(source, fileId);

		const complete = await screen.findByRole("dialog", { name: source.name });
		expect(await within(complete).findByText("Imported")).toBeDefined();
		expect(
			await screen.findByRole("heading", { level: 1, name: "Word import test" }),
		).toBeDefined();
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
		const image = await screen.findByRole("img", { name: "A plain blue rectangle" });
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
		showFilesPage(fileId);
		const linkAround = (image: HTMLElement) => image.closest("a")?.getAttribute("href");

		await pick(await wordImportTestFile(), fileId);
		await screen.findByRole("img", { name: "A linked image" });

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

	it.each([
		{ image: "bmp", fileId: "0199a3a0-0000-7000-8000-000000000006" },
		// A deck keeps an SVG, but a document doesn't.
		{ image: "svg", fileId: "0199a3a0-0000-7000-8000-00000000000f" },
	] as const)(
		"says so when it leaves out an image of a kind the document doesn't show: $image",
		async ({ image, fileId }) => {
			showFilesPage(fileId);

			const file = await wordImportTestFile({ image });
			await pick(file, fileId);

			expect(
				await screen.findByRole("heading", { level: 1, name: "Word import test" }),
			).toBeDefined();
			expect(screen.queryByRole("img", { name: "A plain blue rectangle" })).toBeNull();
			const warning = await screen.findByRole("dialog", { name: `Imported ${file.name}` });
			expect(warning.textContent).toContain("1 image in the Word file was left out.");
		},
	);

	it("keeps an image as the kind its bytes are, whatever the file says it is", async () => {
		const fileId = "0199a3a0-0000-7000-8000-000000000008";
		showFilesPage(fileId);

		// The stand-in API, as the API does, refuses an image sent as a kind its bytes aren't.
		await pick(await wordImportTestFile({ image: "gif called png" }), fileId);

		const image = await screen.findByRole("img", { name: "A plain blue rectangle" });
		expect(image.getAttribute("data-address")).toMatch(new RegExp(`^${keptBy(fileId)}$`));
		expect(await screen.findByText("Imported")).toBeDefined();
	});

	it("leaves the original available if a picture can't be saved", async () => {
		showFilesPage(UNREACHABLE_FILE_ID);
		await pick(await wordImportTestFile(), UNREACHABLE_FILE_ID);
		await screen.findAllByText("Couldn't open the editor");
		expect(screen.getByRole("link", { name: "Download original" })).toBeDefined();
		expect(screen.queryByRole("textbox")).toBeNull();
	});
});
