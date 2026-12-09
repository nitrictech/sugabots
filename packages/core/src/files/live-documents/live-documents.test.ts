import { createHash, randomUUID } from "node:crypto";
import { posix } from "node:path";
import { applySuggestions } from "@handlewithcare/prosemirror-suggest-changes";
import { HocuspocusProvider, HocuspocusProviderWebsocket } from "@hocuspocus/provider";
import {
	type FileWriteOutcome,
	imageTypeOf,
	type LiveEditorBuiltFor,
	MAX_FILE_CONTENT_CHARACTERS,
	MAX_FILE_IMAGES_BYTES,
	MAX_LIVE_DOCUMENT_BYTES,
} from "@sugabots/contracts";
import { boardFromText, EMPTY_BOARD, textOfBoard } from "@sugabots/contracts/boards";
import { DECK_SCHEMA, deckFromHtml, htmlOfDeck } from "@sugabots/contracts/deck-html";
import { boardFromLive, LIVE_BOARD_SCHEMA, moveLiveArtboard } from "@sugabots/contracts/live-board";
import {
	type EditRequest,
	LIVE_DOCUMENT_SCHEMA,
	LIVE_FILE_SIZE_LIMIT_REACHED,
	readFileNameChanged,
	suggestionId,
	suggestionsAsAttributes,
	suggestionsFromAttributes,
	writeEditRequest,
} from "@sugabots/contracts/live-document";
import type { InputOf } from "@sugabots/contracts/operations";
import { EditorState } from "@tiptap/pm/state";
import { prosemirrorToYXmlFragment, yXmlFragmentToProseMirrorRootNode } from "@tiptap/y-tiptap";
import { eq, sql } from "drizzle-orm";
import { Effect, Exit, Scope, Stream } from "effect";
import JSZip from "jszip";
import { DOMParser } from "linkedom";
import mammoth from "mammoth";
import { extractImages, extractText, getDocumentProxy } from "unpdf";
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { applyUpdate, Doc, encodeStateAsUpdate, XmlElement, type XmlFragment, XmlText } from "yjs";
import {
	seedAutomation,
	seedBot,
	seedMember,
	seedMessage,
	seedProjectChat,
	seedRun,
	seedTurn,
} from "../../authentication/seed.test-support.ts";
import { TurnAuthentication } from "../../authentication/turn.ts";
import { BlobStore } from "../../blob-store/blob-store.ts";
import { ChatEvent } from "../../chats/events.ts";
import { seedChat } from "../../chats/seed.test-support.ts";
import { runningTurns } from "../../chats/turns/testing.ts";
import { query, transaction } from "../../database/database.ts";
import {
	bot,
	chat,
	chatParticipant,
	fileEditRequest,
	fileLiveState,
	fileVersion,
	message,
	projectBot,
	projectChat,
	projectMember,
	toolCall,
} from "../../database/schema.ts";
import { closeDatabase, onDatabase, runOnPostgres } from "../../database/testing.ts";
import { createWorkspaceFixture } from "../../database/workspace.test-support.ts";
import { asMember } from "../../operations/chats/testing.ts";
import { type CallOperation, servedRegistry } from "../../operations/testing.ts";
import type { Principal } from "../../principal.ts";
import { approvalRule } from "../../proofs/approved.ts";
import { named } from "../../proofs/proof.ts";
import { proveReachesFile } from "../../proofs/reaches-file.ts";
import { signedIn } from "../../proofs/world.test-support.ts";
import { ChatFileStore } from "../chat-file-store.ts";
import { downloaded } from "../exports/exports.test-support.ts";
import { Files } from "../files.ts";
import { versionKey } from "../versions.ts";
import { readHtml } from "./html-reader.ts";
import { LiveDocuments } from "./live-documents.ts";

/** What the web app's editor of a markdown file says it was built for. */
const DOCUMENT_EDITOR = { schema: LIVE_DOCUMENT_SCHEMA, kind: "markdown" } as const;

/** What the web app's editor of a deck says it was built for. */
const DECK_EDITOR = { schema: LIVE_DOCUMENT_SCHEMA, kind: "slides" } as const;

const LAUNCH_PNG = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
	"base64",
);

/** `slides`, each a slide's HTML, as a deck's HTML is written. */
const deckOf = (...slides: string[]) => htmlOfDeck(deckFromHtml(slides.join("\n"), readHtml));

/** A slide of `layout` holding `boxes`, each a role and the HTML of what its box holds, placed where the layout puts it. */
const slideOf = (layout: string, ...boxes: [role: string, content: string][]) =>
	`<section data-slide data-layout="${layout}"><div data-slide-body>${boxes
		.map(([role, content]) => `<div data-slide-box data-role="${role}">${content}</div>`)
		.join("")}</div></section>`;

const skippedSlide = (slide: string) =>
	slide.replace("<section data-slide", "<section data-slide data-skipped");

/** A deck of a title slide and a slide of goals. */
const LAUNCH_REVIEW = deckOf(
	slideOf("title", ["title", "<h1>Launch review</h1>"]),
	slideOf(
		"bullets",
		["title", "<h2>Goals</h2>"],
		["body", "<ul><li><p>Ship on Friday</p></li></ul>"],
	),
);

/**
 * What each slide of the PowerPoint file `file` says of showing it,
 * PowerPoint's `show`, in the order of its slides: `"0"` for one PowerPoint
 * hides, and `undefined` for one that says nothing, which it shows.
 */
async function shownSettingsOfSlides(file: Uint8Array): Promise<(string | undefined)[]> {
	const zip = await JSZip.loadAsync(file);
	const numberOf = (name: string) => Number(/(\d+)\.xml$/.exec(name)?.[1]);
	const slides = Object.keys(zip.files)
		.filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name))
		.sort((one, other) => numberOf(one) - numberOf(other));
	return Promise.all(
		slides.map(async (name) => {
			const xml = (await zip.file(name)?.async("string")) ?? "";
			return /<p:sld\b[^>]*?\sshow="([^"]*)"/.exec(xml)?.[1];
		}),
	);
}

/** Six slides, each with every box its layout places, empty or not. */
const SIX_SLIDES = deckOf(
	slideOf("title", ["title", "<h1>Launch review</h1>"], ["subtitle", "<p></p>"]),
	slideOf("section", ["label", "<p></p>"], ["title", "<h2>Where we are</h2>"]),
	slideOf(
		"bullets",
		["title", "<h2>Goals</h2>"],
		["body", "<ul><li><p>Ship on Friday</p></li><li><p>Tell support first</p></li></ul>"],
	),
	slideOf(
		"quote",
		["quote", "<blockquote><p>Nothing a member writes is lost.</p></blockquote>"],
		["attribution", "<p></p>"],
	),
	slideOf("bullets", ["title", "<h2>Risks</h2>"], ["body", "<ul><li><p>None yet</p></li></ul>"]),
	slideOf("section", ["label", "<p></p>"], ["title", "<h2>Questions</h2>"]),
);

describe.skipIf(!process.env.DATABASE_URL)("a live document, against Postgres", () => {
	/** The operations, and the live documents they change, as the server builds them for its process. */
	let registry: Awaited<ReturnType<typeof servedRegistry>>;
	let by: { chatId: string; botId: string };
	let projectId: string;
	let workspaceId: string;
	let editorId: string;
	let viewerId: string;
	let outsiderId: string;
	/** The turn a case's bot works in, and the retry key of the message it was asked with. */
	let turnId: string;
	let askedWithKey: string;
	let triggerMessageId: string;
	let replyId: string;

	beforeAll(async () => {
		registry = await servedRegistry();
	});

	afterAll(closeDatabase);

	beforeEach(async () => {
		const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
		const {
			workspace,
			members: { editor, viewer, outsider },
			project,
		} = await createWorkspaceFixture(
			{ name: `Live ${stamp}`, slug: `live-${stamp}` },
			{
				editor: { name: "Kim", email: `kim-${stamp}@example.com`, role: "editor" },
				viewer: { name: "Lee", email: `lee-${stamp}@example.com`, role: "viewer" },
				outsider: { name: "Ola", email: `ola-${stamp}@example.com`, role: "editor" },
			},
			() => ({ project: { name: "Planning", slug: `planning-${stamp}` } }),
		);
		workspaceId = workspace.id;
		projectId = project.id;
		editorId = editor.id;
		viewerId = viewer.id;
		outsiderId = outsider.id;
		await onDatabase((db) =>
			db.insert(projectMember).values(
				[editorId, viewerId].map((memberId) => ({
					workspaceId,
					projectId: project.id,
					memberId,
				})),
			),
		);
		const [planner] = await onDatabase((db) =>
			db
				.insert(bot)
				.values({
					workspaceId,
					name: "Planner",
					handle: `planner-${stamp}`,
					color: "green",
					eyes: "pill",
					model: "claude-opus-4-1-20250805",
					createdById: editorId,
				})
				.returning(),
		);
		if (!planner) throw new Error("fixture");
		await onDatabase((db) =>
			db.insert(projectBot).values({ workspaceId, projectId: project.id, botId: planner.id }),
		);
		const planning = await onDatabase((db) =>
			seedChat(db, {
				workspaceId,
				kind: "project_chat",
				projectId: project.id,
				title: "Planning",
				startedById: editorId,
			}),
		);
		by = { botId: planner.id, chatId: planning.id };
		askedWithKey = randomUUID();
		triggerMessageId = await memberMessage(askedWithKey);
		turnId = await seedTurn(by.chatId, by.botId, triggerMessageId);
		replyId = await seedMessage(by.chatId, { bot: by.botId, turn: turnId });
	});

	/** A message Kim posts in the chat, sent with `retryKey`, as the web app sends one. */
	const memberMessage = async (retryKey: string) => {
		const [row] = await onDatabase((db) =>
			db
				.insert(message)
				.values({
					chatId: by.chatId,
					retryKey,
					authorMemberId: editorId,
					status: "complete",
					parts: [],
					content: "@planner please change the plan",
				})
				.returning({ id: message.id }),
		);
		if (!row) throw new Error("fixture");
		return row.id;
	};

	/** A markdown file the bot made in the chat, at its first version. */
	const seed = (content: string, kind: "markdown" | "html" = "markdown") =>
		runOnPostgres(Files.seedWrittenFile(by, { kind, title: "Launch plan", content }));

	/** A deck the bot made in the chat, holding `content`, at its first version. */
	const seedDeck = (content: string) =>
		runOnPostgres(Files.seedWrittenFile(by, { kind: "slides", title: "Launch review", content }));

	const launchPicture = { name: "launch.png", type: "image/png", bytes: LAUNCH_PNG };
	const uploadPicture = async ({ name, type, bytes } = launchPicture) =>
		registry.call(await signedIn(editorId), "chats.uploadFile", {
			chatId: by.chatId,
			name,
			type,
			content: Stream.make(bytes),
		});

	const attachToRequest = (...fileIds: string[]) =>
		runOnPostgres(
			ChatFileStore.Service.use((files) =>
				files.attach({
					chatId: by.chatId,
					uploaderId: editorId,
					messageId: triggerMessageId,
					fileIds,
				}),
			).pipe(Effect.provide(ChatFileStore.layer)),
		);

	const authenticate = (id: string) =>
		runOnPostgres(
			TurnAuthentication.Service.use((auth) => auth.authenticate(id)).pipe(
				Effect.provide(TurnAuthentication.layer),
			),
		);

	/**
	 * The bot's call `name` with `input` in the turn `inTurn`, allowed, as a
	 * function that makes it in the execution given, by default the one
	 * current when the call was made.
	 */
	const allowedChange = async <
		Name extends "files.write" | "files.edit" | "boards.arrange" | "boards.write",
	>(
		name: Name,
		input: InputOf<Name>,
		inTurn = turnId,
	) => {
		if (name === "files.write" && input.fileId && !("baseRevision" in input)) {
			input = { ...input, baseRevision: (await botReads(input.fileId)).revision };
		}
		const [row] = await onDatabase((db) =>
			db
				.insert(toolCall)
				.values({
					chatId: by.chatId,
					messageId: replyId,
					turnId: inTurn,
					tool: approvalRule(name).tool,
					input,
					executionInput: input,
					status: "awaiting_approval",
					approvalStatus: "allowed",
					decidedById: editorId,
					atOffset: 0,
				})
				.returning({ id: toolCall.id }),
		);
		if (!row) throw new Error("Missing approved call");
		const principal = await authenticate(inTurn);
		return (execution: Principal = principal): Promise<FileWriteOutcome> =>
			runOnPostgres(
				registry.operations[name](execution, input, { kind: "toolCall", toolCall: row.id }),
			);
	};

	/** The file as the bot reads it with file_read. */
	const botReads = async (fileId: string, call: CallOperation = registry.call) =>
		call(await authenticate(turnId), "files.readWritten", { fileId });

	/** What Kim, signed in, reads of the file's versions. */
	const filesAs = (memberId: string) => asMember(registry.call, memberId).files;

	/** Kim's editor in the file's live document, from the process's live documents. */
	const kimJoins = async (
		fileId: string,
		live: LiveDocuments.Interface = registry.liveDocuments,
		builtFor: LiveEditorBuiltFor = DOCUMENT_EDITOR,
	) => joinAs(live, await signedIn(editorId), fileId, "Kim", new Doc(), builtFor);

	/** Kim's deck editor in the deck's live document, from the process's live documents. */
	const kimJoinsDeck = (fileId: string) => kimJoins(fileId, registry.liveDocuments, DECK_EDITOR);

	/** Reject subsequent writes to this file, including updates to a row that already exists. */
	const withSavesRefused = async (fileId: string, check: () => Promise<void>) => {
		await onDatabase((db) =>
			db.execute(
				sql`alter table file_live_state add constraint refuse_test_save check (file_id <> ${fileId}::uuid) not valid`.inlineParams(),
			),
		);
		try {
			await check();
		} finally {
			await onDatabase((db) =>
				db.execute(sql`alter table file_live_state drop constraint refuse_test_save`),
			);
		}
	};

	/** A posted edit request for a turn already seeded in this file's chat. */
	const askFromInside = async (editor: HocuspocusProvider, messageId: string) => {
		const instruction = "Move it to Monday";
		await onDatabase((db) =>
			db
				.insert(fileEditRequest)
				.values({ fileId: editor.configuration.name, messageId, botId: by.botId, instruction }),
		);
		writeEditRequest(editor.document.getMap<EditRequest>("editRequests"), messageId, {
			instruction,
			bot: "Planner",
			answered: false,
		});
		await reachedServer(editor);
	};

	it("publishes a hand edit to the connected editor without writing a file version", async () => {
		const { id: fileId } = await runOnPostgres(
			Files.seedWrittenFile(by, {
				kind: "board",
				title: "Designs",
				content: textOfBoard(EMPTY_BOARD),
			}),
		);
		const write = await (
			await allowedChange("boards.write", { fileId, name: "Home", html: "<p>Hi</p>" })
		)();
		if (write.status !== "written" || !write.artboard) throw new Error("Expected an artboard");
		const { id: artboardId, revision: baseRevision } = write.artboard;
		const kim = await kimJoins(fileId, registry.liveDocuments, {
			kind: "board",
			schema: LIVE_BOARD_SCHEMA,
		});
		try {
			const input = {
				fileId,
				artboardId,
				baseRevision,
				patch: { nodeId: 0, edits: [{ op: "setText", text: "Hello" }] },
			} as const;
			const viewer = await signedIn(viewerId);
			await expect(
				registry.call(viewer, "boards.useDesignSystem", { fileId, designSystemId: null }),
			).rejects.toMatchObject({ _tag: "ActionForbidden" });
			await expect(registry.call(viewer, "boards.editArtboard", input)).rejects.toMatchObject({
				_tag: "ActionForbidden",
			});
			const { revision } = await registry.call(
				await signedIn(editorId),
				"boards.editArtboard",
				input,
			);
			await until(() => boardFromLive(kim.document).artboards[0]?.revision === revision);
			await expect(
				registry.call(viewer, "boards.restoreArtboardRevision", {
					fileId,
					artboardId,
					from: revision,
					to: baseRevision,
				}),
			).rejects.toMatchObject({ _tag: "ActionForbidden" });
			expect(await filesAs(editorId).versions(fileId)).toHaveLength(2);
		} finally {
			kim.destroy();
		}
	});
	it("writes the live arrangement with a bot change, rolling back and replaying the receipt", async () => {
		const artboard = {
			id: randomUUID(),
			name: "Home",
			x: 0,
			y: 0,
			width: 400,
			height: 300,
			revision: "a".repeat(64),
		};
		const original = textOfBoard({ notes: [], artboards: [artboard] });
		const { id } = await runOnPostgres(
			Files.seedWrittenFile(by, { kind: "board", title: "Designs", content: original }),
		);
		const kim = await kimJoins(id, registry.liveDocuments, {
			kind: "board",
			schema: LIVE_BOARD_SCHEMA,
		});
		try {
			moveLiveArtboard(kim.document, artboard.id, { x: 70 });
			await reachedServer(kim);
			expect(boardFromText((await botReads(id)).content).artboards[0]?.x).toBe(70);
			const arrange = (name: string) =>
				allowedChange("boards.arrange", {
					fileId: id,
					baseVersion: 1,
					changes: [{ artboardId: artboard.id, name }],
				});
			expect(await (await arrange("Home"))()).toMatchObject({ status: "unchanged" });
			const write = await arrange("About");
			// Fail the version insert after the live state has been written in the same transaction.
			await onDatabase((db) =>
				db.execute(
					sql`alter table file_version add constraint refuse_board_version check (file_id <> ${id}::uuid) not valid`.inlineParams(),
				),
			);
			try {
				await expect(write()).rejects.toThrow();
				expect((await filesAs(editorId).versions(id)).length).toBe(1);
				expect(boardFromLive(kim.document).artboards[0]?.name).toBe("Home");
			} finally {
				await onDatabase((db) =>
					db.execute(sql`alter table file_version drop constraint refuse_board_version`),
				);
			}
			const receipt = await write();
			expect(receipt).toMatchObject({ status: "written", version: 2 });
			expect(await write()).toEqual(receipt);
			await until(() => boardFromLive(kim.document).artboards[0]?.name === "About");
			expect((await filesAs(editorId).getVersion(id, 1)).content).toBe(original);
			expect(boardFromText((await filesAs(editorId).getVersion(id, 2)).content)).toEqual({
				notes: [],
				artboards: [{ ...artboard, x: 70, name: "About" }],
			});
		} finally {
			kim.destroy();
		}
	});
	it("shares one live document between a member's editor and a bot's file tools, as the process builds them", async () => {
		const made = await seed("# Launch plan\n\nShip on Friday.");
		const kim = await kimJoins(made.id);

		// Kim retitles the plan in their editor.
		firstTextOf(kim.document.getXmlFragment("default")).insert("Launch plan".length, " (draft 2)");
		await reachedServer(kim);
		const written = await (
			await allowedChange("files.edit", {
				fileId: made.id,
				baseVersion: 1,
				oldText: "Ship on Friday.",
				newText: "Ship on Monday.",
			})
		)();

		// Kim's editor hears the change from the copy the bot changed, not from anything stored.
		await until(() => textOf(kim.document).includes("Ship on Monday."));
		expect(textOf(kim.document)).toBe("Launch plan (draft 2)Ship on Monday.");
		expect(written).toMatchObject({ status: "written", version: 2 });
		expect(written).not.toHaveProperty("note");
		expect(await filesAs(editorId).getVersion(made.id, 2)).toMatchObject({
			content: "# Launch plan (draft 2)\n\nShip on Monday.",
		});
		await until(() => namesIn(kim).includes("Planner"));
		expect(namesIn(kim)).toEqual(["Kim", "Planner"]);
		kim.destroy();
	});

	it("keeps live edits after the editor leaves and the originating chat is deleted", async () => {
		const made = await seed("First draft.");
		const kim = await kimJoins(made.id);
		await askFromInside(kim, triggerMessageId);
		firstTextOf(kim.document.getXmlFragment("default")).insert(0, "Kim's ");
		await reachedServer(kim);

		expect(await botReads(made.id)).toMatchObject({ version: 1, content: "Kim's First draft." });
		kim.destroy();

		// Another process: nothing in memory, only what was stored.
		const later = await servedRegistry();
		await until(async () => (await botReads(made.id, later.call)).content === "Kim's First draft.");

		await onDatabase((db) => db.delete(chat).where(eq(chat.id, by.chatId)));
		const reopened = await kimJoins(made.id, later.liveDocuments);
		try {
			expect(textOf(reopened.document)).toBe("Kim's First draft.");
			expect(reopened.document.getMap("editRequests").has(triggerMessageId)).toBe(false);
		} finally {
			reopened.destroy();
		}
	});

	it("suggests a change made in the turn answering an edit request the file records, writing no version", async () => {
		const made = await seed("Ship on Friday.");
		const kim = await kimJoins(made.id);
		await askFromInside(kim, triggerMessageId);

		const outcome = await (
			await allowedChange("files.edit", {
				fileId: made.id,
				baseVersion: 1,
				oldText: "Friday",
				newText: "Monday",
			})
		)();

		expect(outcome).toMatchObject({
			status: "suggested",
			note: expect.stringMatching(/^This change answers an edit request.*suggestion/),
		});
		// Kim's editor holds both wordings, marked; the file still reads as it did.
		await until(() => textOf(kim.document).includes("Monday."));
		expect(textOf(kim.document)).toMatch(
			/^Ship on <deletion[^>]*>Friday\.<\/deletion><insertion[^>]*>Monday\.<\/insertion>$/,
		);
		await until(
			() =>
				kim.document.getMap<EditRequest>("editRequests").get(triggerMessageId)?.answered === true,
		);
		expect(await botReads(made.id)).toMatchObject({ version: 1, content: "Ship on Friday." });
		expect(await filesAs(editorId).versions(made.id)).toHaveLength(1);
		kim.destroy();
	});

	it("suggests a whole paragraph a bot adds on request too", async () => {
		const made = await seed("Ship on Friday.");
		const kim = await kimJoins(made.id);
		await askFromInside(kim, triggerMessageId);

		const outcome = await (
			await allowedChange("files.write", {
				fileId: made.id,
				baseVersion: 1,
				content: "Ship on Friday.\n\nBrief sales too.",
			})
		)();

		expect(outcome).toMatchObject({ status: "suggested" });
		const blocks = kim.document.getXmlFragment("default");
		await until(() => blocks.length === 2);
		// The new paragraph says it is proposed, in the attribute that reaches everyone.
		expect((blocks.get(1) as XmlElement).getAttribute("suggestion")).toContain("insertion");
		expect(await botReads(made.id)).toMatchObject({ version: 1, content: "Ship on Friday." });
		kim.destroy();
	});

	it("refuses a posted SVG in a document, which keeps only pictures", async () => {
		const text = "Launch logo";
		const { id: fileId } = await seed(text);
		const logo = await uploadPicture({
			name: "logo.svg",
			type: "image/svg+xml",
			bytes: Buffer.from(
				'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><rect width="1" height="1" fill="red"/></svg>',
			),
		});
		await attachToRequest(logo.id);
		const edit = await allowedChange("files.edit", {
			fileId,
			baseVersion: 1,
			oldText: text,
			newText: [{ imageAttachment: logo.id, alt: "Launch logo" }],
		});

		await expect(edit()).rejects.toMatchObject({
			_tag: "FileImageNotOfType",
			type: "image/svg+xml",
		});
		expect(await botReads(fileId)).toMatchObject({ version: 1, content: text });
	});

	it("refuses a two-image edit before storing either image when only the first fits", async () => {
		const text = "Launch photos";
		const { id: fileId } = await seed(text);
		const first = await uploadPicture();
		const second = await registry.call(await signedIn(editorId), "chats.uploadFile", {
			chatId: by.chatId,
			name: "other.gif",
			type: "image/gif",
			content: Stream.make(
				Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64"),
			),
		});
		await attachToRequest(first.id, second.id);
		const edit = await allowedChange("files.edit", {
			fileId,
			baseVersion: 1,
			oldText: text,
			newText: [
				{ imageAttachment: first.id, alt: "Launch" },
				"\n\n",
				{ imageAttachment: second.id, alt: "Landing" },
			],
		});
		const folder = BlobStore.key("files", fileId, "images");
		const existing = {
			key: BlobStore.key("files", fileId, "images", "f".repeat(64)),
			contentType: "image/png",
			size: MAX_FILE_IMAGES_BYTES - LAUNCH_PNG.length,
		};
		const blobs = await runOnPostgres(BlobStore.Service);
		const list = blobs.list;
		const listing = vi
			.spyOn(blobs, "list")
			.mockImplementation((prefix) =>
				prefix === folder
					? Effect.map(list(prefix), (entries) => [existing, ...entries])
					: list(prefix),
			);
		const storing = vi.spyOn(blobs, "put");
		onTestFinished(() => {
			listing.mockRestore();
			storing.mockRestore();
		});

		await expect(edit()).rejects.toMatchObject({ _tag: "FileImagesFull" });
		expect(storing.mock.calls.filter(([key]) => key.startsWith(`${folder}/`))).toEqual([]);
		expect(await botReads(fileId)).toMatchObject({ version: 1, content: text });
	});

	it("suggests the posted picture below a paragraph and serves its bytes from the document", async () => {
		const paragraph = "Ship on Friday.";
		const made = await seed(paragraph);
		const kim = await kimJoins(made.id);
		await askFromInside(kim, triggerMessageId);
		const who = await signedIn(editorId);
		const picture = await uploadPicture();
		const edit = await allowedChange("files.edit", {
			fileId: made.id,
			baseVersion: 1,
			oldText: paragraph,
			newText: [`${paragraph}\n\n`, { imageAttachment: picture.id, alt: "Launch photo" }],
		});
		await expect(edit()).rejects.toMatchObject({ _tag: "ChatFileNotFound" });
		await attachToRequest(picture.id);
		const outcome = await edit();
		expect(outcome).toMatchObject({
			status: "suggested",
			note: expect.stringContaining(
				'Embedded 1 picture, with alt text "Launch photo". This change answers an edit request',
			),
		});
		const blocks = kim.document.getXmlFragment("default");
		await until(() => blocks.length === 2);
		const added = blocks.get(1) as XmlElement;
		expect(added.getAttribute("suggestion")).toContain("insertion");
		const image = added.get(0) as XmlElement;
		expect(image.nodeName).toBe("image");
		expect(image.getAttribute("alt")).toBe("Launch photo");
		const address = image.getAttribute("src") as string;
		expect(address).toMatch(new RegExp(`^/api/files/${made.id}/images/[a-f0-9]{64}$`));
		const kept = await registry.call(await signedIn(viewerId), "files.image", {
			fileId: made.id,
			imageId: address.split("/").at(-1) ?? "",
		});
		expect(Buffer.concat(await Effect.runPromise(Stream.runCollect(kept.stream)))).toEqual(
			LAUNCH_PNG,
		);
		expect(await edit()).toEqual(outcome);
		expect(blocks.length).toBe(2);
		expect(await botReads(made.id)).toMatchObject({ version: 1, content: paragraph });
		added.removeAttribute("suggestion");
		await reachedServer(kim);
		const word = await downloaded(registry.call(who, "files.downloadWord", { fileId: made.id }));
		const zip = await JSZip.loadAsync(word.bytes);
		const [embedded] = zip.file(/^word\/media\/.*\.png$/);
		expect(await embedded?.async("nodebuffer")).toEqual(LAUNCH_PNG);
		kim.destroy();
	});

	it("reports both embedded pictures when writing an edit directly", async () => {
		const { id: fileId } = await seed("Logos");
		const picture = await uploadPicture();
		await attachToRequest(picture.id);
		const edit = await allowedChange("files.edit", {
			fileId,
			baseVersion: 1,
			oldText: "Logos",
			newText: [
				{ imageAttachment: picture.id, alt: "Launch logo" },
				"\n\n",
				{ imageAttachment: picture.id, alt: 'Logo marked "draft"' },
			],
		});

		const outcome = await edit();
		expect(outcome).toMatchObject({
			status: "written",
			note: 'Embedded 2 pictures, with alt text "Launch logo" and "Logo marked \\"draft\\"".',
		});
		expect(await edit()).toEqual(outcome);
	});

	it("reports only pictures outside fenced code when writing a document edit", async () => {
		const { id: fileId } = await seed("Logos");
		const picture = await uploadPicture();
		await attachToRequest(picture.id);
		const fencedExample = ["~~~\n", { imageAttachment: picture.id, alt: "Logo example" }, "\n~~~"];
		const edit = await allowedChange("files.edit", {
			fileId,
			baseVersion: 1,
			oldText: "Logos",
			newText: [{ imageAttachment: picture.id, alt: "Launch [logo]" }, "\n\n", ...fencedExample],
		});

		const outcome = await edit();
		const { content } = await botReads(fileId);
		const imageId = createHash("sha256").update(LAUNCH_PNG).digest("hex");
		const address = `/api/files/${fileId}/images/${imageId}`;
		expect(content).toBe(
			`![Launch \\[logo\\]](${address})\n\n~~~\n![Logo example](${address})\n~~~`,
		);
		expect(outcome).toMatchObject({
			status: "written",
			note: 'Embedded 1 picture, with alt text "Launch [logo]".',
		});

		const fenceOnly = await allowedChange("files.edit", {
			fileId,
			baseVersion: 2,
			oldText: content,
			newText: fencedExample,
		});
		const fencedOutcome = await fenceOnly();
		expect(fencedOutcome.status).toBe("written");
		expect(fencedOutcome).not.toHaveProperty("note");
	});

	it("limits simultaneous exports across formats before taking another snapshot, and releases a cancelled request's place", async () => {
		const made = await seed("Launch plan.");
		const viewer = await signedIn(viewerId);
		const input = { fileId: made.id };
		const admitted = 4;
		const snapshot = vi.spyOn(registry.liveDocuments, "documentAsShown");
		for (let index = 0; index < admitted; index++) snapshot.mockReturnValueOnce(Effect.never);
		const requests = (["files.downloadWord", "files.downloadPdf"] as const)
			.flatMap((operation) => [operation, operation])
			.map((operation) => {
				const cancel = new AbortController();
				const { signal } = cancel;
				const request =
					operation === "files.downloadWord"
						? runOnPostgres(registry.operations[operation](viewer, input, { kind: "request" }), {
								signal,
							})
						: runOnPostgres(registry.operations[operation](viewer, input, { kind: "request" }), {
								signal,
							});
				return { cancel, request };
			});
		const [word] = requests;
		const pending = Promise.allSettled(requests.map(({ request }) => request));
		try {
			await until(() => snapshot.mock.calls.length === admitted);
			await expect(registry.call(viewer, "files.downloadPdf", input)).rejects.toMatchObject({
				_tag: "FileExportBusy",
			});
			expect(snapshot).toHaveBeenCalledTimes(admitted);
			word?.cancel.abort();
			await expect(word?.request).rejects.toBeDefined();
			const next = await downloaded(registry.call(viewer, "files.downloadWord", input));
			expect(next.name).toBe("Launch plan.docx");
		} finally {
			for (const { cancel } of requests) cancel.abort();
			await pending;
			snapshot.mockRestore();
		}
	});

	it("lets a viewer save the live edits to Word and PDF while a suggested change is pending", {
		timeout: 30_000,
	}, async () => {
		const rows = Array.from({ length: 40 }, (_, index) => `| Task ${index + 1} | Scheduled |`);
		const made = await seed(
			["Ship on Friday.\n", "| Task | Status |", "| --- | --- |", ...rows].join("\n"),
		);
		const { address } = await registry.call(await signedIn(editorId), "files.keepImage", {
			fileId: made.id,
			type: "image/png",
			content: Stream.make(LAUNCH_PNG),
		});
		const kim = await kimJoins(made.id);
		const blocks = kim.document.getXmlFragment("default");
		firstTextOf(blocks).insert(0, "Kim's plan: ");
		const picture = new XmlElement("image");
		picture.setAttribute("src", address);
		picture.setAttribute("alt", "Launch photo");
		(blocks.get(0) as XmlElement).push([picture]);
		await reachedServer(kim);
		await askFromInside(kim, triggerMessageId);
		const change = await (
			await allowedChange("files.edit", {
				fileId: made.id,
				baseVersion: 1,
				oldText: "Friday",
				newText: "Monday",
			})
		)();
		expect(change.status).toBe("suggested");

		const viewer = await signedIn(viewerId);
		const word = await downloaded(registry.call(viewer, "files.downloadWord", { fileId: made.id }));
		const pdf = await downloaded(registry.call(viewer, "files.downloadPdf", { fileId: made.id }));

		const { value } = await mammoth.extractRawText({ buffer: Buffer.from(word.bytes) });
		expect(value.trim()).toMatch(/^Kim's plan: Ship on Friday\./);
		expect(value).not.toContain("Monday");
		expect(word.name).toBe("Launch plan.docx");
		expect(pdf).toMatchObject({ name: "Launch plan.pdf", contentType: "application/pdf" });
		const read = await getDocumentProxy(pdf.bytes.slice());
		const { text } = await extractText(read);
		expect(text.length).toBeGreaterThan(1);
		expect(text[0]).toContain("Kim's plan: Ship on Friday.");
		expect(text.join(" ")).not.toContain("Monday");
		expect(text.at(-1)).toContain("Task 40");
		expect(await extractImages(read, 1)).toHaveLength(1);
		await expect(
			registry.call(await signedIn(outsiderId), "files.downloadPdf", { fileId: made.id }),
		).rejects.toMatchObject({ _tag: "ResourceHidden" });
		kim.destroy();
	});

	it("makes the same bot's change at once in another turn in the same chat", async () => {
		const made = await seed("Ship on Friday.");
		const kim = await kimJoins(made.id);
		await askFromInside(kim, triggerMessageId);
		const another = await seedTurn(by.chatId, by.botId, await memberMessage(randomUUID()));

		const outcome = await (
			await allowedChange(
				"files.edit",
				{ fileId: made.id, baseVersion: 1, oldText: "Friday", newText: "Monday" },
				another,
			)
		)();

		expect(outcome).toMatchObject({ status: "written", version: 2 });
		await until(() => textOf(kim.document) === "Ship on Monday.");
		expect(kim.document.getMap<EditRequest>("editRequests").get(triggerMessageId)?.answered).toBe(
			false,
		);
		kim.destroy();
	});

	it.each([
		{
			outcome: "written",
			asked: false,
			content: "Ship on Friday.\n\nTell support first.",
			reads: "Ship on Friday.\n\nTell support first.",
			versions: 2,
		},
		{
			outcome: "suggested",
			asked: true,
			content: "Ship on Friday.\n\nTell support first.",
			reads: "Ship on Friday.",
			versions: 1,
		},
		{
			outcome: "unchanged",
			asked: false,
			content: "Ship on Friday.",
			reads: "Ship on Friday.",
			versions: 1,
		},
	] as const)(
		"answers a call made again, at once or in a new execution, with what it did the first time: $outcome",
		async ({ outcome, asked, content, reads, versions }) => {
			const made = await seed("Ship on Friday.");
			const kim = await kimJoins(made.id);
			if (asked) await askFromInside(kim, triggerMessageId);
			const write = await allowedChange("files.write", {
				fileId: made.id,
				baseVersion: 1,
				content,
			});

			const [first, again] = await Promise.all([write(), write()]);
			const later = await write(await authenticate(turnId));

			expect(first).toMatchObject({ status: outcome });
			expect(again).toEqual(first);
			expect(later).toEqual(first);
			expect(await botReads(made.id)).toMatchObject({ content: reads });
			expect(await filesAs(editorId).versions(made.id)).toHaveLength(versions);
			const blocks = kim.document.getXmlFragment("default");
			const shown = outcome === "unchanged" ? 1 : 2;
			await until(() => blocks.length === shown);
			// Long enough for a change made again to reach Kim's editor, which nothing here can watch.
			await new Promise((resolve) => setTimeout(resolve, 150));
			expect(blocks.length).toBe(shown);
			kim.destroy();
		},
	);

	it("changes nothing in the live document for a superseded execution", async () => {
		const made = await seed("Ship on Friday.");
		const kim = await kimJoins(made.id);
		const edit = await allowedChange("files.edit", {
			fileId: made.id,
			baseVersion: 1,
			oldText: "Friday",
			newText: "Monday",
		});
		await authenticate(turnId);

		await expect(edit()).rejects.toMatchObject({ _tag: "TurnExecutionSuperseded" });
		expect(await botReads(made.id)).toMatchObject({ version: 1, content: "Ship on Friday." });
		expect(textOf(kim.document)).toBe("Ship on Friday.");
		kim.destroy();
	});

	it("refuses a change to a live document based on an older version, changing nothing", async () => {
		const made = await seed("Ship on Friday.");
		const kim = await kimJoins(made.id);
		await (
			await allowedChange("files.edit", {
				fileId: made.id,
				baseVersion: 1,
				oldText: "Friday",
				newText: "Monday",
			})
		)();

		const stale = await allowedChange("files.write", {
			fileId: made.id,
			baseVersion: 1,
			content: "Ship on Sunday.",
		});

		await expect(stale()).rejects.toMatchObject({ _tag: "FileStale", currentVersion: 2 });
		expect(await botReads(made.id)).toMatchObject({ version: 2, content: "Ship on Monday." });
		kim.destroy();
	});

	it("refuses a whole-file replacement after a member changes another paragraph at the same version", async () => {
		const made = await seed("Friday.\n\nBefore.");
		const kim = await kimJoins(made.id);
		const current = await botReads(made.id);
		const write = await allowedChange("files.write", {
			fileId: made.id,
			baseVersion: current.version,
			baseRevision: current.revision,
			content: "Monday.\n\nBefore.",
		});
		const second = kim.document.getXmlFragment("default").get(1) as XmlElement;
		(second.get(0) as XmlText).insert(0, "Updated: ");
		await reachedServer(kim);
		await expect(write()).rejects.toMatchObject({ _tag: "FileStale", currentVersion: 1 });
		expect((await botReads(made.id)).content).toContain("Updated: Before.");
		kim.destroy();
	});

	it("treats the editor's request map only as display data", async () => {
		const made = await seed("Friday.");
		const kim = await kimJoins(made.id);
		kim.document
			.getMap("editRequests")
			.set(triggerMessageId, { bot: "Planner", instruction: "Change it", answered: false });
		await reachedServer(kim);
		const write = await allowedChange("files.edit", {
			fileId: made.id,
			baseVersion: 1,
			oldText: "Friday",
			newText: "Monday",
		});
		expect(await write()).toMatchObject({ status: "written" });
		kim.destroy();
	});
	it("refuses an edit whose text isn't in the live document exactly once", async () => {
		const made = await seed("Ship on Friday.");
		const kim = await kimJoins(made.id);
		firstTextOf(kim.document.getXmlFragment("default")).insert(0, "Friday: ");
		await reachedServer(kim);

		const edit = await allowedChange("files.edit", {
			fileId: made.id,
			baseVersion: 1,
			oldText: "Friday",
			newText: "Monday",
		});

		await expect(edit()).rejects.toMatchObject({ _tag: "EditTextUnmatched", matches: 2 });
		expect(textOf(kim.document)).toBe("Friday: Ship on Friday.");
		kim.destroy();
	});

	it("neither deletes nor writes over a block from a newer version of Sugabots, which it cannot read", async () => {
		const made = await seed("Ship on Friday.");
		const kim = await kimJoins(made.id);
		const blocks = kim.document.getXmlFragment("default");
		blocks.push([new XmlElement("fromANewerVersion")]);
		await reachedServer(kim);

		const read = await botReads(made.id);
		const edit = await allowedChange("files.edit", {
			fileId: made.id,
			baseVersion: 1,
			oldText: "Friday",
			newText: "Monday",
		});

		expect(read.content).toBe("Ship on Friday.");
		await expect(
			registry.call(await signedIn(viewerId), "files.downloadWord", { fileId: made.id }),
		).rejects.toMatchObject({ _tag: "LiveDocumentUnreadable", reason: "partlyReadable" });
		await expect(edit()).rejects.toMatchObject({
			_tag: "LiveDocumentUnreadable",
			reason: "partlyReadable",
		});
		expect(blocks.toArray().map((block) => (block as XmlElement).nodeName)).toEqual([
			"paragraph",
			"fromANewerVersion",
		]);
		expect(textOf(kim.document)).toBe("Ship on Friday.");
		kim.destroy();
	});

	it("writes into a blank file a member has opened", async () => {
		const made = await seed("");
		const kim = await kimJoins(made.id);

		const outcome = await (
			await allowedChange("files.write", {
				fileId: made.id,
				baseVersion: 1,
				content: "First line.",
			})
		)();

		expect(outcome).toMatchObject({ status: "written", version: 2 });
		await until(() => textOf(kim.document) === "First line.");
		kim.destroy();
	});

	it.each([false, true])(
		"handles a title-only write to an open file (edit request: %s)",
		async (asked) => {
			const made = await seed("Ship on Friday.");
			const kim = await kimJoins(made.id);
			if (asked) await askFromInside(kim, triggerMessageId);
			const current = await botReads(made.id);
			const replace = await allowedChange("files.write", {
				fileId: made.id,
				baseVersion: 1,
				baseRevision: current.revision,
				title: "Release",
				content: current.content,
			});
			if (asked) {
				await expect(replace()).rejects.toMatchObject({
					_tag: "SuggestionBlocked",
					reason: "title",
				});
				expect(await filesAs(editorId).get(made.id)).toMatchObject({
					title: "Launch plan",
					version: 1,
				});
			} else {
				expect(await replace()).toMatchObject({ status: "written", title: "Release", version: 2 });
				expect(await filesAs(editorId).get(made.id)).toMatchObject({
					title: "Release",
					content: current.content,
				});
			}
			kim.destroy();
		},
	);

	it("leaves a file nobody has opened as its versions, and writes them as on any other file", async () => {
		const made = await seed("Text with a [^1] footnote.");

		expect(await botReads(made.id)).toMatchObject({ content: "Text with a [^1] footnote." });
		const outcome = await (
			await allowedChange("files.write", {
				fileId: made.id,
				baseVersion: 1,
				content: "Text with a [^1] footnote, kept as written.",
			})
		)();

		expect(outcome).toMatchObject({ status: "written", version: 2 });
		expect(await botReads(made.id)).toMatchObject({
			content: "Text with a [^1] footnote, kept as written.",
		});
		expect(
			await runOnPostgres(
				named(await signedIn(editorId), made.id, (member, file) =>
					Effect.flatMap(proveReachesFile(member, file), registry.liveDocuments.textForBots),
				),
			),
		).toBeUndefined();
	});

	it("streams current edits to a viewer and rejects their writes", async () => {
		const made = await seed("Ship on Friday.");
		const lee = await joinAs(registry.liveDocuments, await signedIn(viewerId), made.id, "Lee");
		const kim = await kimJoins(made.id);
		try {
			expect(lee.authorizedScope).toBe("readonly");
			firstTextOf(kim.document.getXmlFragment("default")).insert(0, "Kim: ");
			await until(() => textOf(lee.document) === "Kim: Ship on Friday.");
			firstTextOf(lee.document.getXmlFragment("default")).insert(0, "Lee: ");
			// Presence from the same socket is handled after the viewer's update.
			lee.setAwarenessField("user", { name: "Lee reading" });
			await until(() =>
				[...(kim.awareness?.getStates().values() ?? [])].some(
					(s) => s.user?.name === "Lee reading",
				),
			);
			expect(await botReads(made.id)).toMatchObject({ content: "Kim: Ship on Friday." });
		} finally {
			kim.destroy();
			lee.destroy();
		}
	});

	it("accepts only the edit that fits when two editors type at the markdown limit", async () => {
		const original = "# Plan".padEnd(MAX_FILE_CONTENT_CHARACTERS - 1, "a");
		const { id } = await seed(original);
		const first = await kimJoins(id);
		const second = await kimJoins(id);
		const viewer = await joinAs(registry.liveDocuments, await signedIn(viewerId), id, "Lee");
		const notices: HocuspocusProvider[] = [];
		for (const editor of [first, second, viewer]) {
			editor.on("stateless", ({ payload }: { payload: string }) => {
				if (payload === LIVE_FILE_SIZE_LIMIT_REACHED) notices.push(editor);
			});
		}
		const heading = (editor: HocuspocusProvider) =>
			firstTextOf(editor.document.getXmlFragment("default"));
		let expected: string;
		try {
			heading(first).insert(0, "B");
			heading(second).insert(0, "C");
			await until(() => notices.length > 0);
			const accepted = notices[0] === first ? "C" : "B";
			expected = original.replace("# ", `# ${accepted}`);
			await until(() => heading(viewer).toString() === expected.slice(2));
			expect(notices).toHaveLength(1);
			expect(notices[0]).not.toBe(viewer);
			const rejected = notices[0] === first ? first : second;
			heading(rejected).delete(0, heading(rejected).length);
			rejected.setAwarenessField("user", { name: "Rejoining" });
			await until(() => namesIn(viewer).includes("Rejoining"));
			expect((await botReads(id)).content === expected).toBe(true);
		} finally {
			first.destroy();
			second.destroy();
			viewer.destroy();
		}
		const later = await servedRegistry();
		await until(async () => (await botReads(id, later.call)).content === expected);
	});

	it("keeps a deck suggestion pending when accepting its escaped HTML would exceed the limit", async () => {
		const { id } = await seedDeck(LAUNCH_REVIEW);
		const member = await kimJoinsDeck(id);
		const other = await kimJoinsDeck(id);
		try {
			const title = textInSlide(member.document.getXmlFragment("default"), 0);
			const proposedId = suggestionId("added", { kind: "member", memberId: editorId, name: "Kim" });
			const proposed = "&".repeat(Math.ceil(MAX_FILE_CONTENT_CHARACTERS / "&amp;".length));
			title.insert(0, proposed, { insertion: { id: proposedId } });
			await reachedServer(member);
			const otherTitle = textInSlide(other.document.getXmlFragment("default"), 0);
			await until(() => otherTitle.length === title.length);
			expect((await botReads(id)).content).toBe(LAUNCH_REVIEW);

			const notices: string[] = [];
			member.on("stateless", ({ payload }: { payload: string }) => notices.push(payload));
			title.format(0, proposed.length, { insertion: null });
			await until(() => notices.includes(LIVE_FILE_SIZE_LIMIT_REACHED));
			expect(otherTitle.toDelta()[0]?.attributes?.insertion).toMatchObject({
				id: proposedId,
			});
			expect((await botReads(id)).content).toBe(LAUNCH_REVIEW);
		} finally {
			member.destroy();
			other.destroy();
		}
	});

	it("counts pending suggestions and editor metadata together for members and bots", async () => {
		const { id } = await seed("# Plan\n\nFriday.");
		const member = await kimJoins(id);
		try {
			const title = firstTextOf(member.document.getXmlFragment("default"));
			title.insert(0, "x".repeat(MAX_LIVE_DOCUMENT_BYTES - 2048), {
				insertion: {
					id: suggestionId("added", { kind: "member", memberId: editorId, name: "Kim" }),
				},
			});
			await reachedServer(member);
			expect((await botReads(id)).content).toBe("# Plan\n\nFriday.");

			const write = await allowedChange("files.edit", {
				fileId: id,
				baseVersion: 1,
				oldText: "Friday.",
				newText: "Monday.".repeat(1024),
			});
			await expect(write()).rejects.toMatchObject({
				_tag: "FileTooLarge",
				maxSize: MAX_LIVE_DOCUMENT_BYTES,
			});

			const notices: string[] = [];
			member.on("stateless", ({ payload }: { payload: string }) => notices.push(payload));
			writeEditRequest(member.document.getMap("editRequests"), triggerMessageId, {
				bot: "Planner",
				instruction: "Move it to Monday. ".repeat(256),
				answered: false,
			});
			await until(() => notices.includes(LIVE_FILE_SIZE_LIMIT_REACHED));
			const other = await kimJoins(id);
			try {
				expect(firstTextOf(other.document.getXmlFragment("default")).length).toBe(title.length);
				expect(other.document.getMap("editRequests").has(triggerMessageId)).toBe(false);
				expect((await botReads(id)).content).toBe("# Plan\n\nFriday.");
			} finally {
				other.destroy();
			}
		} finally {
			member.destroy();
		}
	});

	it("bounds the combined size of updates even when a deck holds content its schema cannot read", async () => {
		const { id } = await seedDeck(LAUNCH_REVIEW);
		const member = await kimJoinsDeck(id);
		const other = await kimJoinsDeck(id);
		try {
			const paragraph = new XmlElement("paragraph");
			const words = new XmlText();
			paragraph.push([words]);
			member.document.getXmlFragment("default").push([paragraph]);
			const half = "x".repeat(MAX_LIVE_DOCUMENT_BYTES / 2);
			words.insert(0, half);
			await reachedServer(member);
			const receivedLength = () => {
				const block = other.document.getXmlFragment("default").toArray().at(-1);
				const text = block instanceof XmlElement && block.get(0);
				return text instanceof XmlText ? text.length : undefined;
			};
			await until(() => receivedLength() === half.length);
			const notices: string[] = [];
			member.on("stateless", ({ payload }: { payload: string }) => notices.push(payload));
			words.insert(half.length, half);
			await until(() => notices.includes(LIVE_FILE_SIZE_LIMIT_REACHED));
			expect(receivedLength()).toBe(half.length);
		} finally {
			member.destroy();
			other.destroy();
		}
	});

	it("refuses a first live document that exceeds the byte limit and keeps the saved version", async () => {
		const { id } = await seed("Plan");
		const content = "a".repeat(MAX_LIVE_DOCUMENT_BYTES);
		await writeLastVersion(id, content);
		await expect(joinFrom(await signedIn(editorId), id, DOCUMENT_EDITOR)).rejects.toMatchObject({
			_tag: "FileTooLarge",
			maxSize: MAX_LIVE_DOCUMENT_BYTES,
		});
		expect((await botReads(id)).content.length).toBe(content.length);
		expect(
			await onDatabase((db) =>
				db
					.select({ id: fileLiveState.fileId })
					.from(fileLiveState)
					.where(eq(fileLiveState.fileId, id)),
			),
		).toHaveLength(0);
	});

	it("persists a reduction to legacy live state still over its byte limit, and refuses new growth", async () => {
		const { id } = await seed("Plan");
		const legacy = new Doc();
		const paragraph = new XmlElement("paragraph");
		legacy.getXmlFragment("default").push([paragraph]);
		paragraph.push([new XmlText("Plan")]);
		legacy.getText("notes").insert(0, "x".repeat(MAX_LIVE_DOCUMENT_BYTES + 8192));
		await onDatabase((db) =>
			db.insert(fileLiveState).values({
				fileId: id,
				state: Buffer.from(encodeStateAsUpdate(legacy)),
			}),
		);
		legacy.destroy();
		const member = await kimJoins(id);
		try {
			const notes = member.document.getText("notes");
			notes.delete(0, 4096);
			await reachedServer(member);
			const growText = await allowedChange("files.edit", {
				fileId: id,
				baseVersion: 1,
				oldText: "Plan",
				newText: "Updated plan for Friday",
			});
			await expect(growText()).rejects.toMatchObject({ _tag: "FileTooLarge" });
			const notices: string[] = [];
			member.on("stateless", ({ payload }: { payload: string }) => notices.push(payload));
			notes.insert(0, "More notes".repeat(128));
			await until(() => notices.includes(LIVE_FILE_SIZE_LIMIT_REACHED));
		} finally {
			member.destroy();
		}
		await until(async () => {
			const [saved] = await onDatabase((db) =>
				db.select().from(fileLiveState).where(eq(fileLiveState.fileId, id)),
			);
			if (!saved) return false;
			const copy = new Doc();
			applyUpdate(copy, saved.state);
			return copy.getText("notes").length === MAX_LIVE_DOCUMENT_BYTES + 4096;
		});
	});

	it("checks an editor's change against a bot write already saving the last character that fits", async () => {
		const original = "# Plan\n\n".padEnd(MAX_FILE_CONTENT_CHARACTERS - 1, "a");
		const { id } = await seed(original);
		const member = await kimJoins(id);
		const write = await allowedChange("files.edit", {
			fileId: id,
			baseVersion: 1,
			oldText: "Plan",
			newText: "Plans",
		});
		const saving = Promise.withResolvers<void>();
		const resume = Promise.withResolvers<void>();
		const blobs = await runOnPostgres(BlobStore.Service);
		const put = blobs.put;
		const paused = vi.spyOn(blobs, "put").mockImplementation((key, content) =>
			put(key, content).pipe(
				Effect.tap(() =>
					Effect.promise(() => {
						saving.resolve();
						return resume.promise;
					}),
				),
			),
		);
		const notices: string[] = [];
		member.on("stateless", ({ payload }: { payload: string }) => notices.push(payload));
		try {
			const writing = write();
			await saving.promise;
			const paragraph = member.document.getXmlFragment("default").get(1) as XmlElement;
			(paragraph.get(0) as XmlText).insert(0, "A");
			await new Promise<void>((resolve) => setImmediate(resolve));
			resume.resolve();
			expect(await writing).toMatchObject({ status: "written" });
			await until(() => notices.includes(LIVE_FILE_SIZE_LIMIT_REACHED));
			expect((await botReads(id)).content === original.replace("Plan", "Plans")).toBe(true);
		} finally {
			resume.resolve();
			paused.mockRestore();
			member.destroy();
		}
	});

	it("allows an oversized markdown file to be shortened in steps and refuses an oversized offline edit on rejoin", async () => {
		const { id } = await seed("Legacy");
		await writeLastVersion(id, "a".repeat(MAX_FILE_CONTENT_CHARACTERS + 2));
		const member = await kimJoins(id);
		const kept = member.document;
		const words = firstTextOf(kept.getXmlFragment("default"));
		try {
			words.delete(0, 1);
			await reachedServer(member);
			expect((await botReads(id)).content.length).toBe(MAX_FILE_CONTENT_CHARACTERS + 1);
			words.delete(0, 1);
			await reachedServer(member);
		} finally {
			member.destroy();
		}
		words.insert(0, "offline");

		const notices: string[] = [];
		const rejoined = await joinAs(
			registry.liveDocuments,
			await signedIn(editorId),
			id,
			"Kim",
			kept,
			DOCUMENT_EDITOR,
			(payload) => notices.push(payload),
		);
		try {
			await until(() => notices.includes(LIVE_FILE_SIZE_LIMIT_REACHED));
			expect((await botReads(id)).content.length).toBe(MAX_FILE_CONTENT_CHARACTERS);
		} finally {
			rejoined.destroy();
		}
	});

	/** Joins `principal` to the file's live document from an editor built for `builtFor`, sending nowhere. */
	const joinFrom = (
		principal: Principal,
		fileId: string,
		builtFor: LiveEditorBuiltFor | undefined,
	) =>
		runOnPostgres(
			named(principal, fileId, (acting, file) =>
				proveReachesFile(acting, file).pipe(
					Effect.flatMap((reach) =>
						registry.liveDocuments.join(reach, builtFor, { send: () => {}, close: () => {} }),
					),
				),
			),
		);

	it("leaves no receipt or editor update when saving a bot change fails, then retries and replays it", async () => {
		const made = await seed("Original");
		const waiting = await joinFrom(await signedIn(editorId), made.id, DOCUMENT_EDITOR);
		waiting.leave();
		const write = await allowedChange("files.edit", {
			fileId: made.id,
			baseVersion: 1,
			oldText: "Original",
			newText: "Revised",
		});
		await withSavesRefused(made.id, async () => {
			await expect(write()).rejects.toThrow();
			expect((await filesAs(editorId).versions(made.id)).length).toBe(1);
		});
		const kim = await kimJoins(made.id);
		expect(textOf(kim.document)).toBe("Original");
		const receipt = await write();
		expect(receipt).toMatchObject({ status: "written", version: 2 });
		expect(await write()).toEqual(receipt);
		await until(() => textOf(kim.document) === "Revised");
		kim.destroy();
	});

	it.each([true, false])(
		"loads the committed version with the editor's first frame (joined before write: %s)",
		async (joinBeforeWrite) => {
			const made = await seed("Original");
			const first = joinBeforeWrite
				? await joinFrom(await signedIn(editorId), made.id, DOCUMENT_EDITOR)
				: undefined;
			const write = await allowedChange("files.edit", {
				fileId: made.id,
				baseVersion: 1,
				oldText: "Original",
				newText: "Revised",
			});
			await write();
			const kim = await kimJoins(made.id);
			expect(textOf(kim.document)).toBe("Revised");
			first?.leave();
			kim.destroy();
		},
	);

	it.each(["markdown", "slides"] as const)(
		"follows the first title of a new %s file until a member renames it",
		async (kind) => {
			const who = await signedIn(editorId);
			const { fileId } = await registry.call(who, "files.create", { projectId, kind });
			expect((await filesAs(editorId).get(fileId)).title).toBe(
				kind === "slides" ? "Untitled Slides" : "Untitled",
			);
			const editor = kind === "slides" ? await kimJoinsDeck(fileId) : await kimJoins(fileId);
			try {
				const heading = elementsIn(editor.document.getXmlFragment("default")).find(
					(node) => node.nodeName === "heading",
				);
				if (!heading) throw new Error("Expected an editable title");
				const words = new XmlText("Launch\0 plan");
				heading.insert(0, [words]);
				await until(async () => (await filesAs(viewerId).get(fileId)).title === "Launch plan");
				words.insert(words.length, " for Friday");
				await until(
					async () => (await filesAs(viewerId).get(fileId)).title === "Launch plan for Friday",
				);
				let announced: string | undefined;
				editor.on("stateless", ({ payload }: { payload: string }) => {
					const change = readFileNameChanged(payload);
					if (change._tag === "Some") announced = change.value.title;
				});
				await registry.call(who, "files.rename", { fileId, title: "Marketing brief" });
				await until(() => announced === "Marketing brief");
				words.insert(words.length, " morning");
				await reachedServer(editor);
			} finally {
				editor.destroy();
			}
			const reopened = kind === "slides" ? await kimJoinsDeck(fileId) : await kimJoins(fileId);
			try {
				expect(reopened.document.getXmlFragment("default").toString()).toContain(
					"Launch\0 plan for Friday morning",
				);
			} finally {
				reopened.destroy();
			}
			const later = await servedRegistry();
			await until(async () =>
				(await botReads(fileId, later.call)).content.includes("Friday morning"),
			);
			expect(await filesAs(viewerId).get(fileId)).toMatchObject({
				title: "Marketing brief",
				version: 1,
			});
		},
		15000,
	);

	it.each(["markdown", "slides"] as const)(
		"creates a project-owned %s file and opens its first version",
		async (kind) => {
			const who = await signedIn(editorId);
			const { fileId } = await registry.call(who, "files.create", { projectId, kind });
			const expected = {
				id: fileId,
				kind,
				title: kind === "slides" ? "Untitled Slides" : "Untitled",
				chatId: null,
				createdBy: { memberId: editorId, name: "Kim" },
			};
			expect(await registry.call(who, "files.listInProject", { projectId })).toContainEqual(
				expect.objectContaining(expected),
			);
			const join = () => (kind === "slides" ? kimJoinsDeck(fileId) : kimJoins(fileId));
			const editor = await join();
			try {
				const request = {
					fileId,
					chatId: null,
					botId: by.botId,
					retryKey: randomUUID(),
					message: "Draft an outline",
					instruction: "Draft an outline",
				};
				await expect(
					registry.call(who, "files.requestEdit", { ...request, botId: randomUUID() }),
				).rejects.toMatchObject({ _tag: "BotHasNoModel" });
				expect(
					await onDatabase((db) =>
						db
							.select({ id: projectChat.chatId })
							.from(projectChat)
							.where(eq(projectChat.startRetryKey, request.retryKey)),
					),
				).toHaveLength(0);
				const [posted, retried] = await Promise.all([
					registry.call(who, "files.requestEdit", request),
					registry.call(who, "files.requestEdit", request),
				]);
				expect(posted.chatId).not.toBe(by.chatId);
				expect(await filesAs(editorId).get(fileId)).toMatchObject({
					lastEditChatId: posted.chatId,
				});
				expect(await filesAs(viewerId).get(fileId)).not.toHaveProperty("lastEditChatId");
				const expectedPost = {
					id: posted.id,
					chatId: posted.chatId,
					fileEdit: { fileId, botId: by.botId, instruction: request.instruction },
				};
				expect(posted).toMatchObject(expectedPost);
				expect(retried).toMatchObject(expectedPost);
				const reopenedChat = await registry.call(who, "chats.get", {
					chatId: posted.chatId,
					limit: 10,
				});
				expect(reopenedChat.messages).toContainEqual(expect.objectContaining(expectedPost));
				expect(await runOnPostgres(runningTurns(posted.chatId))).toMatchObject([
					{ request: { triggerMessageId: posted.id, botId: by.botId } },
				]);
				await until(() => editor.document.getMap("editRequests").has(posted.id));
				await onDatabase((db) => db.delete(chat).where(eq(chat.id, posted.chatId)));
				expect(await filesAs(editorId).get(fileId)).not.toHaveProperty("lastEditChatId");
				if (kind === "markdown") {
					const heading = editor.document.getXmlFragment("default").get(0) as XmlElement;
					heading.insert(0, [new XmlText("Planning")]);
					await until(() => !editor.document.getMap("editRequests").has(posted.id));
				}
				const reopened = await join();
				try {
					expect(reopened.document.getMap("editRequests").has(posted.id)).toBe(false);
					await until(() => !editor.document.getMap("editRequests").has(posted.id));
				} finally {
					reopened.destroy();
				}
			} finally {
				editor.destroy();
			}
			const opened = await filesAs(viewerId).get(fileId);
			expect(opened).toMatchObject({
				...expected,
				title: kind === "markdown" ? "Planning" : expected.title,
				shownVersion: { number: 1, author: expected.createdBy },
			});
			if (kind === "slides") expect(opened.content).toContain('data-layout="title"');
			else expect(opened.content).toBe("# ");
			await expect(filesAs(outsiderId).get(fileId)).rejects.toMatchObject({
				_tag: "ResourceHidden",
			});
		},
	);

	it("sends a bot's heading change and explicit rename to the open editor", async () => {
		const { fileId } = await registry.call(await signedIn(editorId), "files.create", {
			projectId,
			kind: "markdown",
		});
		const editor = await kimJoins(fileId);
		const names: string[] = [];
		editor.on("stateless", ({ payload }: { payload: string }) => {
			const event = readFileNameChanged(payload);
			if (event._tag === "Some") names.push(event.value.title);
		});
		try {
			const fromHeading = await allowedChange("files.write", {
				fileId,
				baseVersion: 1,
				content: "# Project brief",
			});
			expect(await fromHeading()).toMatchObject({ title: "Project brief", version: 2 });
			const rename = await allowedChange("files.write", {
				fileId,
				baseVersion: 2,
				title: "Release brief",
				content: "# Project brief",
			});
			expect(await rename()).toMatchObject({ title: "Release brief", version: 3 });
			await until(() => names.length >= 2);
			expect(names).toEqual(["Project brief", "Release brief"]);

			const edit = await allowedChange("files.edit", {
				fileId,
				baseVersion: 3,
				oldText: "Project brief",
				newText: "Final draft",
			});
			expect(await edit()).toMatchObject({ title: "Release brief", version: 4 });
		} finally {
			editor.destroy();
		}
	});

	it("sends the first edit request with its attachments once, in the chat prepared for them", async () => {
		const who = await signedIn(editorId);
		const { fileId } = await registry.call(who, "files.create", { projectId, kind: "slides" });
		const first = { fileId, retryKey: randomUUID(), instruction: "Use the brief for slide 2" };
		const started = await registry.call(who, "files.startEditChat", first);
		expect(await registry.call(who, "files.startEditChat", first)).toEqual(started);
		expect(await registry.call(who, "chats.get", { ...started, limit: 10 })).toMatchObject({
			messages: [],
		});
		const upload = await registry.call(who, "chats.uploadFile", {
			...started,
			name: "brief.txt",
			type: "text/plain",
			content: Stream.make(new TextEncoder().encode("Launch Tuesday")),
		});
		const request = {
			...first,
			...started,
			botId: by.botId,
			message: `Edit the open slide deck.\n\n${first.instruction}`,
			attachments: [upload.id],
		};
		await expect(
			registry.call(who, "files.requestEdit", {
				...request,
				attachments: [randomUUID(), upload.id],
			}),
		).rejects.toMatchObject({ _tag: "UnsentAttachmentsNotFound" });
		const posted = await registry.call(who, "files.requestEdit", request);
		expect(posted.parts).toContainEqual({ type: "file", ...upload });
		expect((await registry.call(who, "files.requestEdit", request)).id).toBe(posted.id);
		await expect(
			registry.call(who, "files.requestEdit", { ...request, attachments: [] }),
		).rejects.toMatchObject({ _tag: "MessageRetryKeyConflict" });
		const reopened = await registry.call(who, "chats.get", { ...started, limit: 10 });
		expect(reopened.messages).toHaveLength(1);
		expect(reopened.messages[0]).toMatchObject({
			fileEdit: { fileId, instruction: first.instruction },
			parts: posted.parts,
		});
		const recipient = reopened.participants.find(({ id }) => id === by.botId);
		if (!recipient) throw new Error("The requested bot is missing from the chat");
		const reply = await registry.call(who, "chats.send", {
			...started,
			retryKey: randomUUID(),
			message: `@${recipient.handle} thanks`,
			replyTo: posted.id,
		});
		expect(reply.replyTo?.preview).toBe(first.instruction);
		const afterReply = await registry.call(who, "chats.get", { ...started, limit: 10 });
		expect(afterReply.messages.find(({ id }) => id === reply.id)?.replyTo).toEqual(reply.replyTo);
	});

	it("accepts another project chat for a file once its originating chat is gone", async () => {
		const member = await signedIn(editorId);
		const { id: fileId } = await seed("Ship on Friday.");
		const otherChat = await seedProjectChat(workspaceId, projectId, editorId);
		const request = {
			fileId,
			botId: by.botId,
			message: "Change Friday to Monday",
			instruction: "Change Friday to Monday",
			retryKey: randomUUID(),
			chatId: otherChat,
		};
		await expect(registry.call(member, "files.requestEdit", request)).rejects.toMatchObject({
			_tag: "ResourceHidden",
		});

		await onDatabase((db) => db.delete(chat).where(eq(chat.id, by.chatId)));

		expect(await registry.call(member, "files.requestEdit", request)).toMatchObject({
			chatId: otherChat,
			fileEdit: { fileId, instruction: request.instruction },
		});
		const started = await registry.call(member, "files.startEditChat", {
			fileId,
			retryKey: randomUUID(),
			instruction: "Draft a new section",
		});
		expect(await registry.call(member, "chats.get", { ...started, limit: 1 })).toMatchObject({
			messages: [],
		});
	});

	it("takes a request about a file a run made in the run's own chat, not its automation's feed", async () => {
		const member = await signedIn(editorId);
		const automationId = await seedAutomation(workspaceId, projectId);
		const feed = await onDatabase((db) =>
			seedChat(db, { workspaceId, kind: "automation_feed", automationId, title: "Feed" }),
		);
		const ran = await seedRun(workspaceId, automationId, by.botId, "manual", {
			state: "completed",
		});
		const made = await runOnPostgres(
			Files.seedWrittenFile(
				{ botId: by.botId, chatId: ran.chat },
				{ kind: "markdown", title: "Run notes", content: "Ship on Friday." },
			),
		);
		const request = {
			fileId: made.id,
			botId: by.botId,
			message: "Change Friday to Monday",
			instruction: "Change Friday to Monday",
		};

		await expect(
			registry.call(member, "files.requestEdit", {
				...request,
				retryKey: randomUUID(),
				chatId: feed.id,
			}),
		).rejects.toMatchObject({ _tag: "ResourceHidden" });
		expect(
			await registry.call(member, "files.requestEdit", {
				...request,
				retryKey: randomUUID(),
				chatId: ran.chat,
			}),
		).toMatchObject({ chatId: ran.chat, fileEdit: { fileId: made.id } });
	});

	it("reopens a project file at the run's chat it was last asked about in", async () => {
		const who = await signedIn(editorId);
		const automationId = await seedAutomation(workspaceId, projectId);
		await onDatabase((db) =>
			seedChat(db, { workspaceId, kind: "automation_feed", automationId, title: "Feed" }),
		);
		const ran = await seedRun(workspaceId, automationId, by.botId, "manual", {
			state: "completed",
		});
		const { fileId } = await registry.call(who, "files.create", { projectId, kind: "markdown" });

		await registry.call(who, "files.requestEdit", {
			fileId,
			chatId: ran.chat,
			botId: by.botId,
			retryKey: randomUUID(),
			message: "Add the run's findings",
			instruction: "Add the run's findings",
		});

		expect(await filesAs(editorId).get(fileId)).toMatchObject({ lastEditChatId: ran.chat });
	});

	it("commits an edit request with its message and projects its selected bot and instruction", async () => {
		const made = await seed("Friday.");
		const kim = await kimJoins(made.id);
		const [place] = await onDatabase((db) =>
			db.select().from(projectBot).where(eq(projectBot.botId, by.botId)),
		);
		if (!place) throw new Error("Planner is missing its project");
		const member = await signedIn(await seedMember(place.workspaceId, "admin"));
		const mentioned = await seedBot(place.workspaceId, { createdById: editorId });
		const handle = `quoted-${randomUUID()}`;
		await onDatabase((db) =>
			db
				.update(bot)
				.set({ model: "claude-opus-4-1-20250805", handle })
				.where(eq(bot.id, mentioned.id)),
		);
		await onDatabase((db) =>
			db.insert(projectBot).values({
				workspaceId: place.workspaceId,
				projectId: place.projectId,
				botId: mentioned.id,
			}),
		);
		const input = {
			fileId: made.id,
			chatId: by.chatId,
			botId: by.botId,
			retryKey: askedWithKey,
			message: `Please change the date in the paragraph about @${handle}`,
			instruction: "Move it to Monday",
		};
		await expect(
			registry.call(member, "files.requestEdit", { ...input, chatId: null }),
		).rejects.toMatchObject({ _tag: "ResourceHidden" });
		const posted = await registry.call(member, "files.requestEdit", input);
		expect((await registry.call(member, "files.requestEdit", input)).id).toBe(posted.id);
		await until(() => kim.document.getMap("editRequests").has(posted.id));
		expect(kim.document.getMap("editRequests").get(posted.id)).toEqual({
			bot: "Planner",
			instruction: input.instruction,
			answered: false,
		});
		const [row] = await onDatabase((db) =>
			db.select().from(fileEditRequest).where(eq(fileEditRequest.messageId, posted.id)),
		);
		expect(row).toMatchObject({ fileId: made.id, botId: by.botId, instruction: input.instruction });
		await expect(
			registry.call(member, "files.requestEdit", { ...input, instruction: "Use Tuesday" }),
		).rejects.toMatchObject({ _tag: "MessageRetryKeyConflict" });
		const participants = await onDatabase((db) =>
			db
				.select({ id: chatParticipant.botId })
				.from(chatParticipant)
				.where(eq(chatParticipant.chatId, by.chatId)),
		);
		expect(participants).toContainEqual({ id: by.botId });
		expect(participants).not.toContainEqual({ id: mentioned.id });
		// Kim used the same retry key in the same chat. Only the other member's message asked for an edit.
		const unrelated = await allowedChange("files.edit", {
			fileId: made.id,
			baseVersion: 1,
			oldText: "Friday",
			newText: "Tuesday",
		});
		expect(await unrelated()).toMatchObject({ status: "written" });

		await runOnPostgres(
			transaction(
				registry.liveDocuments.settleEditRequests([
					ChatEvent.TurnAbandoned({
						chatId: by.chatId,
						botId: by.botId,
						triggerMessageId: posted.id,
						reason: "mention",
						outcome: { state: "cancelled" },
					}),
				]),
			),
		);
		await until(
			() => kim.document.getMap<EditRequest>("editRequests").get(posted.id)?.answered === true,
		);
		await expect(
			registry.call(member, "files.requestEdit", { ...input, botId: crypto.randomUUID() }),
		).rejects.toMatchObject({ _tag: "MessageRetryKeyConflict" });
		await expect(
			registry.call(member, "files.requestEdit", {
				...input,
				retryKey: randomUUID(),
				botId: crypto.randomUUID(),
			}),
		).rejects.toMatchObject({ _tag: "BotHasNoModel" });
		kim.destroy();
	});

	it("joins no bot to a live document, nor a member outside the file's project, nor anyone to a page", async () => {
		const made = await seed("Ship on Friday.");
		const page = await seed("<p>Chart</p>", "html");

		await expect(
			joinFrom(await authenticate(turnId), made.id, DOCUMENT_EDITOR),
		).rejects.toMatchObject({ _tag: "ActionForbidden", proof: "IsMember" });
		await expect(
			joinFrom(await signedIn(outsiderId), made.id, DOCUMENT_EDITOR),
		).rejects.toMatchObject({ _tag: "ResourceHidden" });
		await expect(
			joinFrom(await signedIn(editorId), page.id, DOCUMENT_EDITOR),
		).rejects.toMatchObject({ _tag: "ResourceHidden" });
	});

	it("lets in only an editor built for the live documents' schema and the file's kind, which would otherwise delete what it can't hold", async () => {
		const made = await seed("Ship on Friday.");
		const kim = await signedIn(editorId);

		for (const builtFor of [
			{ schema: LIVE_DOCUMENT_SCHEMA - 1, kind: "markdown" },
			{ schema: LIVE_DOCUMENT_SCHEMA, kind: "slides" },
			undefined,
		] as const) {
			await expect(joinFrom(kim, made.id, builtFor)).rejects.toMatchObject({
				_tag: "LiveEditorRefused",
			});
		}
		const deck = await seedDeck(LAUNCH_REVIEW);
		await expect(joinFrom(kim, deck.id, DOCUMENT_EDITOR)).rejects.toMatchObject({
			_tag: "LiveEditorRefused",
		});
		const joined = await joinFrom(kim, made.id, DOCUMENT_EDITOR);
		joined.leave();
	});

	describe("of a deck", () => {
		/** A deck as a bot writes one by hand: in a page of its own, some boxes left where the layout puts them. */
		const WRITTEN = `<!DOCTYPE html>
<html><head><title>Launch review</title></head><body>
<section data-slide data-layout="bullets">
  <div data-slide-body>
    <div data-slide-box data-role="title"><h2>Goals</h2></div>
    <div data-slide-box data-role="body"><ul><li>Ship on Friday</li></ul></div>
    <div data-slide-box style="left:680px;top:144px;width:200px;height:96px;background:#0f766e"><p>On track</p></div>
  </div>
</section>
</body></html>`;

		/** The deck the bot made of `WRITTEN`, which Kim has opened, so that it is live. */
		const openedDeck = async () => {
			const made = await seedDeck(WRITTEN);
			return { made, kim: await kimJoinsDeck(made.id) };
		};

		const pictureParagraph = "<p>Picture goes here</p>";
		const deckWithImageBox = deckOf(
			slideOf("title", ["title", "<h1>Launch review</h1>"], ["image", pictureParagraph]),
		);
		const slideBody = "<div data-slide-body>";
		const bodyWithNewBox = (text: string) => `${slideBody}<div data-slide-box><p>${text}</p></div>`;

		async function openDeckForPictureEdit(pictureFile = launchPicture) {
			const { id: fileId } = await seedDeck(deckWithImageBox);
			const kim = await kimJoinsDeck(fileId);
			onTestFinished(() => kim.destroy());
			await askFromInside(kim, triggerMessageId);
			const picture = await uploadPicture(pictureFile);
			const image = { imageAttachment: picture.id, alt: "Console & controllers" };
			const edit = async (oldText: string, newText: InputOf<"files.edit">["newText"]) =>
				(await allowedChange("files.edit", { fileId, baseVersion: 1, oldText, newText }))();
			return { fileId, kim, shared: kim.document.getXmlFragment("default"), image, edit };
		}

		it("refuses a posted SVG a deck can't keep as static artwork, leaving the slide intact", async () => {
			const { shared, image, edit } = await openDeckForPictureEdit({
				name: "page.svg",
				type: "image/svg+xml",
				bytes: Buffer.from(
					'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><foreignObject width="1" height="1"><p xmlns="http://www.w3.org/1999/xhtml">Hi</p></foreignObject></svg>',
				),
			});
			const original = shared.toString();
			await attachToRequest(image.imageAttachment);

			await expect(edit(pictureParagraph, ["<p>", image, "</p>"])).rejects.toMatchObject({
				_tag: "FileImageNotOfType",
				type: "image/svg+xml",
			});
			expect(shared.toString()).toBe(original);
		});

		it("refuses an unposted picture and leaves the slide intact when a replacement does not produce an image", async () => {
			const { shared, image, edit } = await openDeckForPictureEdit();
			const original = shared.toString();
			const misplaced = ['<img alt="Handheld console" data-address="', image, '">'];
			await expect(edit(pictureParagraph, ["<p>", image, "</p>"])).rejects.toMatchObject({
				_tag: "ChatFileNotFound",
			});
			await attachToRequest(image.imageAttachment);
			for (const [oldText, replacement] of [
				[pictureParagraph, `<p>${JSON.stringify(misplaced)}</p>`],
				[pictureParagraph, ['<p><img data-address="', image, '" alt="Handheld console"></p>']],
				[pictureParagraph, `<p>Photo: ${JSON.stringify([image])}</p>`],
				[pictureParagraph, ["<p>Photo<!--", image, "--></p>"]],
				[pictureParagraph, ['<p><img data-address="prefix', image, '"></p>']],
				[slideBody, bodyWithNewBox(`, ${JSON.stringify(image)}, "`)],
				[
					slideBody,
					`${slideBody}<div data-slide-box data-role="image" style="left: 80px; top: 56px; width: 150px; height: 150px"><img alt="Launch logo" data-address=""></div>`,
				],
				[pictureParagraph, '<p><img alt="Launch logo"></p>'],
				[pictureParagraph, '<p><img alt="Launch logo" data-address="   "></p>'],
				[pictureParagraph, `<ul><li><p>${JSON.stringify(image)}</p></li></ul>`],
			] as const) {
				await expect(edit(oldText, replacement)).rejects.toMatchObject({
					_tag: "DeckHtmlRefused",
					reason: "imagePlacement",
				});
			}
			expect(shared.toString()).toBe(original);
		});

		it.each([
			"structured replacement",
			"whole image box",
			"bare picture object in a new box",
		] as const)("embeds a posted picture from a %s", async (placement) => {
			const { shared, image, edit } = await openDeckForPictureEdit();
			await attachToRequest(image.imageAttachment);
			const at = deckWithImageBox.indexOf(pictureParagraph);
			const box = deckWithImageBox.slice(
				deckWithImageBox.lastIndexOf("<div", at),
				deckWithImageBox.indexOf("</div>", at) + "</div>".length,
			);
			const pictureText = JSON.stringify(image).replaceAll("&", "&amp;");
			const placePicture = {
				"structured replacement": () => edit(pictureParagraph, ["<p>", image, "</p>"]),
				"whole image box": () => edit(box, box.replace("Picture goes here", `[${pictureText}]`)),
				"bare picture object in a new box": () => edit(slideBody, bodyWithNewBox(pictureText)),
			};
			const outcome = await placePicture[placement]();
			expect(outcome).toMatchObject({
				status: "suggested",
				note: expect.stringContaining(
					`Embedded 1 picture, with alt text "${image.alt}". This change answers an edit request`,
				),
			});
			await until(() => elementsIn(shared).some((node) => node.nodeName === "image"));
			expect(
				elementsIn(shared)
					.filter((node) => node.nodeName === "image")
					.map((node) => node.getAttribute("alt")),
			).toEqual([image.alt]);
		});

		it.each([
			launchPicture,
			{
				name: "launch.svg",
				type: "image/svg+xml",
				bytes: Buffer.from(
					'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 20"><rect width="20" height="20" fill="red"/><circle cx="30" cy="10" r="10" fill="blue"/></svg>',
				),
			},
		])(
			"keeps a posted $name in exports after the member accepts its paragraph",
			{ timeout: 30_000 },
			async (pictureFile) => {
				const { fileId, kim, shared, image, edit } = await openDeckForPictureEdit(pictureFile);
				await attachToRequest(image.imageAttachment);
				const replacement = `<p>${JSON.stringify([image]).replaceAll("&", "&amp;")}</p>`;
				expect(await edit(pictureParagraph, replacement)).toMatchObject({ status: "suggested" });
				await until(() => elementsIn(shared).some((node) => node.nodeName === "image"));
				const pictures = elementsIn(shared).filter((node) => node.nodeName === "image");
				expect(pictures.map((node) => node.getAttribute("alt"))).toEqual([image.alt]);
				const address = String(pictures[0]?.getAttribute("src"));
				expect(address).toMatch(new RegExp(`^/api/files/${fileId}/images/[a-f0-9]{64}$`));
				expect(await botReads(fileId)).toMatchObject({ content: deckWithImageBox, version: 1 });
				const doc = suggestionsFromAttributes(
					yXmlFragmentToProseMirrorRootNode(shared, DECK_SCHEMA),
				);
				expect(
					applySuggestions(EditorState.create({ doc }), (transaction) =>
						prosemirrorToYXmlFragment(suggestionsAsAttributes(transaction.doc), shared),
					),
				).toBe(true);
				await reachedServer(kim);
				expect((await botReads(fileId)).content).toContain(address);
				const viewer = await signedIn(viewerId);
				const deck = await downloaded(
					registry.call(viewer, "files.downloadPowerPoint", { fileId }),
				);
				const zip = await JSZip.loadAsync(deck.bytes);
				const xml = async (part: string) =>
					new DOMParser().parseFromString(
						(await zip.file(part)?.async("string")) ?? "",
						"text/xml",
					);
				const slide = await xml("ppt/slides/slide1.xml");
				const picture = slide.getElementsByTagName("p:pic")[0];
				const embed = picture?.getElementsByTagName("a:blip")[0]?.getAttribute("r:embed");
				expect(embed).toBeTruthy();
				const relationships = await xml("ppt/slides/_rels/slide1.xml.rels");
				const target = relationships
					.querySelector(`Relationship[Id="${embed}"]`)
					?.getAttribute("Target");
				const media = target ? zip.file(posix.resolve("/ppt/slides", target).slice(1)) : undefined;
				const png = await media?.async("nodebuffer");
				expect(png && imageTypeOf(png)).toBe("image/png");
				if (pictureFile.type === "image/png") expect(png).toEqual(LAUNCH_PNG);
				const pdf = await downloaded(registry.call(viewer, "files.downloadPdf", { fileId }));
				expect(await extractImages(await getDocumentProxy(pdf.bytes), 1)).toHaveLength(1);
			},
		);

		it("writes a bot's edit to a deck into its live document, keeping the version as the live deck's text", async () => {
			const made = await seedDeck(LAUNCH_REVIEW);
			const kim = await kimJoinsDeck(made.id);
			// Kim retitles the deck in their editor.
			textInSlide(kim.document.getXmlFragment("default"), 0).insert(
				"Launch review".length,
				" (draft 2)",
			);
			await reachedServer(kim);

			const written = await (
				await allowedChange("files.edit", {
					fileId: made.id,
					baseVersion: 1,
					oldText: "Ship on Friday",
					newText: "Ship on Monday",
				})
			)();

			expect(written).toMatchObject({ status: "written", version: 2 });
			expect(await filesAs(editorId).getVersion(made.id, 2)).toMatchObject({
				content: LAUNCH_REVIEW.replace("Launch review", "Launch review (draft 2)").replace(
					"Ship on Friday",
					"Ship on Monday",
				),
			});
			await until(() => slideTexts(kim.document).includes("Ship on Monday"));
			kim.destroy();
		});

		it("changes only the slide a bot's change changes, keeping what a member typed elsewhere before it arrived", async () => {
			const made = await seedDeck(SIX_SLIDES);
			const kim = await kimJoinsDeck(made.id);
			const content = kim.document.getXmlFragment("default");
			const elementsBefore = elementsIn(content);
			// What Kim types into the fifth slide, before the bot's change reaches their editor.
			const typing = new Doc();
			applyUpdate(typing, encodeStateAsUpdate(kim.document));
			textInSlide(typing.getXmlFragment("default"), 4).insert("Risks".length, " we see");

			const written = await (
				await allowedChange("files.edit", {
					fileId: made.id,
					baseVersion: 1,
					oldText: "Ship on Friday",
					newText: "Ship on Monday",
				})
			)();
			await until(() => slideTexts(kim.document).includes("Ship on Monday"));
			applyUpdate(kim.document, encodeStateAsUpdate(typing));

			expect(written).toMatchObject({ status: "written" });
			// No slide, and nothing in one, was put in another's place: each is changed where it is.
			const elementsAfter = elementsIn(content);
			expect(elementsAfter).toHaveLength(elementsBefore.length);
			expect(elementsAfter.every((element, index) => element === elementsBefore[index])).toBe(true);
			await reachedServer(kim);
			expect(await botReads(made.id)).toMatchObject({
				content: SIX_SLIDES.replace("Ship on Friday", "Ship on Monday").replace(
					"<h2>Risks</h2>",
					"<h2>Risks we see</h2>",
				),
			});
			kim.destroy();
		});

		it("refuses a requested slide reorder before the bot adds any suggestion to the live deck", async () => {
			const goals = slideOf("bullets", ["title", "<h2>Goals</h2>"]);
			const members = slideOf("bullets", ["title", "<h2>Members</h2>"]);
			const launch = slideOf("bullets", ["title", "<h2>Launch</h2>"]);
			const thanks = slideOf("bullets", ["title", "<h2>Thanks</h2>"]);
			const made = await seedDeck(deckOf(goals, members, launch, thanks));
			const kim = await kimJoinsDeck(made.id);
			await askFromInside(kim, triggerMessageId);
			const current = await botReads(made.id);
			const before = kim.document.getXmlFragment("default").toString();
			const reorder = await allowedChange("files.write", {
				fileId: made.id,
				baseVersion: current.version,
				baseRevision: current.revision,
				content: deckOf(members, launch, goals, thanks),
			});

			await expect(reorder()).rejects.toMatchObject({
				_tag: "SuggestionBlocked",
				reason: "slideOrder",
			});
			expect(await botReads(made.id)).toEqual(current);
			kim.destroy();
			const reopened = await kimJoinsDeck(made.id);
			expect(reopened.document.getXmlFragment("default").toString()).toBe(before);
			reopened.destroy();
		});

		it("suggests colouring a slide a bot was asked to from inside the deck, with the words it changes there, as one suggestion every editor sees", async () => {
			const made = await seedDeck(SIX_SLIDES);
			const kim = await kimJoinsDeck(made.id);
			await askFromInside(kim, triggerMessageId);
			// The goals are the first slide in bullets.
			const coloured = SIX_SLIDES.replace(
				'data-layout="bullets"',
				'data-layout="bullets" style="background: #0f172a"',
			);

			const outcome = await (
				await allowedChange("files.write", {
					fileId: made.id,
					baseVersion: 1,
					content: coloured.replace("Ship on Friday", "Ship on Monday"),
				})
			)();

			expect(outcome).toMatchObject({
				status: "suggested",
				note: expect.stringContaining("how the deck looks"),
			});
			const goals = kim.document.getXmlFragment("default").get(2) as XmlElement;
			// The new background shows at once, and the slide says, to every editor, what it was.
			await until(() => goals.getAttribute("background") === "#0f172a");
			expect(JSON.parse(goals.getAttribute("suggestion") as string)).toMatchObject([
				{
					type: "modification",
					attrs: { type: "attr", attrName: "background", previousValue: null, newValue: "#0f172a" },
				},
			]);
			expect(slideTexts(kim.document)).toContain("Monday");
			// The deck reads as it did until somebody accepts the suggestion.
			expect(await botReads(made.id)).toMatchObject({ version: 1, content: SIX_SLIDES });
			expect(await filesAs(editorId).versions(made.id)).toHaveLength(1);
			kim.destroy();
		});

		it("neither deletes nor writes over a part of a slide from a newer version of Sugabots", async () => {
			const made = await seedDeck(SIX_SLIDES);
			const kim = await kimJoinsDeck(made.id);
			const body = (kim.document.getXmlFragment("default").get(1) as XmlElement).get(
				0,
			) as XmlElement;
			body.push([new XmlElement("fromANewerVersion")]);
			await reachedServer(kim);

			const edit = await allowedChange("files.edit", {
				fileId: made.id,
				baseVersion: 1,
				oldText: "Friday",
				newText: "Monday",
			});

			await expect(edit()).rejects.toMatchObject({
				_tag: "LiveDocumentUnreadable",
				reason: "partlyReadable",
			});
			for (const operation of ["files.downloadPdf", "files.downloadPowerPoint"] as const) {
				await expect(
					registry.call(await signedIn(viewerId), operation, { fileId: made.id }),
				).rejects.toMatchObject({ _tag: "LiveDocumentUnreadable", reason: "partlyReadable" });
			}
			expect(body.toArray().map((block) => (block as XmlElement).nodeName)).toEqual([
				"slideBox",
				"slideBox",
				"fromANewerVersion",
			]);
			kim.destroy();
		});

		it("neither reads, writes nor saves a live deck holding what no deck can, as a document's paragraph", async () => {
			const made = await seedDeck(LAUNCH_REVIEW);
			const kim = await kimJoinsDeck(made.id);
			const paragraph = new XmlElement("paragraph");
			paragraph.insert(0, [new XmlText("Loose words")]);
			kim.document.getXmlFragment("default").push([paragraph]);
			await reachedServer(kim);
			const notADeck = { _tag: "LiveDocumentUnreadable", reason: "notADeck" };

			await expect(botReads(made.id)).rejects.toMatchObject(notADeck);
			const edit = await allowedChange("files.edit", {
				fileId: made.id,
				baseVersion: 1,
				oldText: "Friday",
				newText: "Monday",
			});
			await expect(edit()).rejects.toMatchObject(notADeck);
			await expect(
				registry.call(await signedIn(viewerId), "files.downloadPowerPoint", { fileId: made.id }),
			).rejects.toMatchObject(notADeck);
			expect(kim.document.getXmlFragment("default").length).toBe(3);
			kim.destroy();
		});

		it("opens no deck whose last version can't be read whole, rather than one that says less", async () => {
			const made = await seedDeck(LAUNCH_REVIEW);
			await writeLastVersion(made.id, `${"<div>".repeat(20_000)}Goals${"</div>".repeat(20_000)}`);
			const unreadable = { _tag: "DeckHtmlUnreadable", reason: "nestedTooDeeply" };

			await expect(joinFrom(await signedIn(editorId), made.id, DECK_EDITOR)).rejects.toMatchObject(
				unreadable,
			);
			await expect(
				registry.call(await signedIn(viewerId), "files.downloadPdf", { fileId: made.id }),
			).rejects.toMatchObject(unreadable);
		});

		it("saves a deck as members see it now as a PowerPoint file and a PDF, a slide and a page for each of its slides", async () => {
			const made = await seedDeck(LAUNCH_REVIEW);
			const kim = await kimJoinsDeck(made.id);
			await (
				await allowedChange("files.write", {
					fileId: made.id,
					baseVersion: 1,
					content: [LAUNCH_REVIEW, slideOf("section", ["title", "<h2>Next steps</h2>"])].join("\n"),
				})
			)();
			const lee = await signedIn(viewerId);

			const powerPoint = await downloaded(
				registry.call(lee, "files.downloadPowerPoint", { fileId: made.id }),
			);
			const pdf = await downloaded(registry.call(lee, "files.downloadPdf", { fileId: made.id }));

			expect(powerPoint).toMatchObject({
				name: "Launch review.pptx",
				contentType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
			});
			const slides = Object.keys((await JSZip.loadAsync(powerPoint.bytes)).files).filter((name) =>
				/^ppt\/slides\/slide\d+\.xml$/.test(name),
			);
			expect(slides.sort()).toEqual([
				"ppt/slides/slide1.xml",
				"ppt/slides/slide2.xml",
				"ppt/slides/slide3.xml",
			]);
			expect(pdf).toMatchObject({ name: "Launch review.pdf", contentType: "application/pdf" });
			expect((await getDocumentProxy(pdf.bytes.slice())).numPages).toBe(3);
			kim.destroy();
		});

		it("counts tables on skipped slides toward the PowerPoint limit, names the table that exceeds it, and saves the next deck", async () => {
			/** `rows` rows by 1,001 columns: a cell merged across 1,000 columns and a total, then rows of one cell. */
			const wideTable = (rows: number) =>
				`<table><tr><td colspan="1000"><p>Q</p></td><td><p>Total</p></td></tr>${"<tr><td><p>North</p></td></tr>".repeat(rows - 1)}</table>`;
			const salesSlide = (table: string) =>
				slideOf("bullets", ["title", "<h2>Sales</h2>"], ["body", table]);
			const title = slideOf("title", ["title", "<h1>Launch review</h1>"]);
			const lee = await signedIn(viewerId);
			// A PowerPoint file holds a table as rows by its widest row's columns, and writes at most 20,000 such cells.
			const refusals = [
				{
					deck: deckOf(title, skippedSlide(salesSlide(wideTable(20)))),
					slide: 2,
					table: 1,
					rows: 20,
					columns: 1001,
				},
				{
					deck: deckOf(
						title,
						salesSlide(wideTable(10)),
						salesSlide(`<table><tr><td><p>A</p></td></tr></table>${wideTable(10)}`),
					),
					slide: 3,
					table: 2,
					rows: 10,
					columns: 1001,
				},
			];

			for (const { deck, ...table } of refusals) {
				const made = await seedDeck(deck);
				await expect(
					registry.call(lee, "files.downloadPowerPoint", { fileId: made.id }),
				).rejects.toMatchObject({ _tag: "PowerPointTablesTooLarge", ...table, maxCells: 20_000 });
			}
			const next = await seedDeck(
				deckOf(
					title,
					salesSlide(
						'<table><tr><th colspan="2"><p>Region</p></th><th><p>Total</p></th></tr><tr><td><p>North</p></td></tr></table>',
					),
				),
			);
			const powerPoint = await downloaded(
				registry.call(lee, "files.downloadPowerPoint", { fileId: next.id }),
			);

			const slide = await (await JSZip.loadAsync(powerPoint.bytes))
				.file("ppt/slides/slide2.xml")
				?.async("string");
			expect(slide).toContain('gridSpan="2"');
			expect(slide).toContain("North");
		});

		it("leaves a slide skipped when presenting out of the deck's PDF but keeps it hidden in its PowerPoint file, and makes no PDF when every slide is skipped", async () => {
			const backup = skippedSlide(slideOf("section", ["title", "<h2>Backup figures</h2>"]));
			const closing = slideOf("section", ["title", "<h2>Thank you</h2>"]);
			const made = await seedDeck(deckOf(LAUNCH_REVIEW, backup, closing));
			const lee = await signedIn(viewerId);

			const pdf = await downloaded(registry.call(lee, "files.downloadPdf", { fileId: made.id }));
			const powerPoint = await downloaded(
				registry.call(lee, "files.downloadPowerPoint", { fileId: made.id }),
			);

			const { text } = await extractText(await getDocumentProxy(pdf.bytes.slice()));
			expect(text.map((page) => page.replace(/\s+/g, " ").trim())).toEqual([
				"Launch review",
				"Goals Ship on Friday",
				"Thank you",
			]);
			expect(await shownSettingsOfSlides(powerPoint.bytes)).toEqual([
				undefined,
				undefined,
				"0",
				undefined,
			]);

			const allSkipped = await seedDeck(
				skippedSlide(slideOf("title", ["title", "<h1>Draft</h1>"])),
			);
			await expect(
				registry.call(lee, "files.downloadPdf", { fileId: allSkipped.id }),
			).rejects.toMatchObject({ _tag: "EverySlideSkipped" });
			const hiddenOnly = await downloaded(
				registry.call(lee, "files.downloadPowerPoint", { fileId: allSkipped.id }),
			);
			expect(await shownSettingsOfSlides(hiddenOnly.bytes)).toEqual(["0"]);
		});

		it("names the editor's slide number when a PDF can't draw a picture after a skipped slide", async () => {
			const skipped = skippedSlide(slideOf("title", ["title", "<h1>Backup figures</h1>"]));
			const { id: fileId } = await seedDeck(skipped);
			const { address } = await registry.call(await signedIn(editorId), "files.keepImage", {
				fileId,
				type: "image/svg+xml",
				content: Stream.make(
					Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="0" height="0"/>'),
				),
			});
			const chart = slideOf("image", [
				"image",
				`<p><img data-address="${address}" alt="Revenue chart"></p>`,
			]);
			await (
				await allowedChange("files.write", {
					fileId,
					baseVersion: 1,
					content: deckOf(skipped, chart),
				})
			)();

			await expect(
				registry.call(await signedIn(viewerId), "files.downloadPdf", { fileId }),
			).rejects.toMatchObject({
				_tag: "SlidePictureExportFailed",
				slideNumber: 2,
				description: "Revenue chart",
			});
		});

		it("hides downloads for unsupported file kinds", async () => {
			const plan = await seed("Ship on Friday.");
			const deck = await seedDeck(LAUNCH_REVIEW);
			const page = await seed("<p>Ship on Friday.</p>", "html");
			const lee = await signedIn(viewerId);
			const hidden = { _tag: "ResourceHidden" };

			await expect(
				registry.call(lee, "files.downloadPowerPoint", { fileId: plan.id }),
			).rejects.toMatchObject(hidden);
			await expect(
				registry.call(lee, "files.downloadPdf", { fileId: page.id }),
			).rejects.toMatchObject(hidden);
			await expect(
				registry.call(lee, "files.downloadWord", { fileId: deck.id }),
			).rejects.toMatchObject(hidden);
		});

		it.each([
			["empty", ""],
			["only a comment", "<!-- The slides go here. -->"],
			["unreadable", `${"<div>".repeat(20_000)}Goals${"</div>".repeat(20_000)}`],
		])(
			"leaves a live deck as it was when a bot replaces it with HTML that is %s, saying why",
			async (_, content) => {
				const { made, kim } = await openedDeck();
				const before = (await botReads(made.id)).content;

				const replace = await allowedChange("files.write", {
					fileId: made.id,
					baseVersion: 1,
					content,
				});

				await expect(replace()).rejects.toMatchObject({ _tag: "DeckHtmlRefused" });
				expect(await botReads(made.id)).toMatchObject({ version: 1, content: before });
				kim.destroy();
			},
		);

		it("keeps the live deck's own text as the version a replacement writes", async () => {
			const { made, kim } = await openedDeck();

			const written = await (
				await allowedChange("files.write", {
					fileId: made.id,
					baseVersion: 1,
					content: WRITTEN.replace("Ship on Friday", "Ship on Monday"),
				})
			)();

			const live = (await botReads(made.id)).content;
			expect(live).toContain("Ship on Monday");
			expect(written).toMatchObject({ status: "written", version: 2 });
			expect(await filesAs(editorId).getVersion(made.id, 2)).toMatchObject({ content: live });
			kim.destroy();
		});

		it("keeps the live deck's own text as the version an edit writes", async () => {
			const { made, kim } = await openedDeck();

			const written = await (
				await allowedChange("files.edit", {
					fileId: made.id,
					baseVersion: 1,
					oldText: "On track",
					newText: "Behind",
				})
			)();

			const live = (await botReads(made.id)).content;
			expect(live).toContain("Behind");
			expect(written).toMatchObject({ status: "written", version: 2 });
			expect(await filesAs(editorId).getVersion(made.id, 2)).toMatchObject({ content: live });
			kim.destroy();
		});

		it.each([
			["rounds a box's corners", "background: #0f766e", "background: #0f766e; border-radius: 12px"],
			["makes a box see-through", "background: #0f766e", "background: #0f766e; opacity: 0.5"],
			["shades a box", "background: #0f766e", "background: #0f766e; box-shadow: 0 2px 4px #000"],
			["gives a line a class", "<p>On track</p>", '<p class="badge">On track</p>'],
			[
				"sizes words in em",
				"<p>On track</p>",
				'<p><span style="font-size: 1.5em">On track</span></p>',
			],
		])(
			"reports an edit that only %s, which a deck doesn't keep, as unchanged, writing no version",
			async (_, oldText, newText) => {
				const { made, kim } = await openedDeck();

				const outcome = await (
					await allowedChange("files.edit", { fileId: made.id, baseVersion: 1, oldText, newText })
				)();

				expect(outcome).toMatchObject({
					status: "unchanged",
					note: expect.stringContaining("Of CSS a deck keeps only"),
				});
				expect(await botReads(made.id)).toMatchObject({ version: 1 });
				expect(await filesAs(editorId).versions(made.id)).toHaveLength(1);
				kim.destroy();
			},
		);
	});

	/**
	 * Replaces what the file's last version holds with `content`, as stored
	 * by a version of Sugabots that kept what this one can't read.
	 */
	const writeLastVersion = (fileId: string, content: string) =>
		runOnPostgres(
			Effect.gen(function* () {
				const blobs = yield* BlobStore.Service;
				const [version] = yield* query((db) =>
					db.select({ id: fileVersion.id }).from(fileVersion).where(eq(fileVersion.fileId, fileId)),
				);
				if (!version) return yield* Effect.die(new Error("The file has no version"));
				yield* blobs.put(versionKey(fileId, version.id), {
					stream: Stream.succeed(new TextEncoder().encode(content)),
					contentType: "text/html; charset=utf-8",
				});
			}),
		);

	describe("as the server stops and starts", () => {
		/**
		 * The process's live documents, until `running` closes, as when the
		 * server stops, or until the case has finished.
		 */
		const liveDocumentsIn = (running = Scope.makeUnsafe()) => {
			onTestFinished(() => Effect.runPromise(Scope.close(running, Exit.void)));
			return runOnPostgres(LiveDocuments.make.pipe(Scope.provide(running)));
		};

		/** What `live` gives a bot of the file, through a member's reach of it. */
		const textIn = async (live: LiveDocuments.Interface, fileId: string) =>
			runOnPostgres(
				named(await signedIn(editorId), fileId, (member, file) =>
					Effect.flatMap(proveReachesFile(member, file), live.textForBots),
				),
			);

		/** A markdown file and a deck, each nobody has changed, and the editor each is opened in. */
		const unchangedFiles = [
			{
				what: "markdown file",
				made: () => seed("# Launch plan\n\nShip on Friday."),
				text: "# Launch plan\n\nShip on Friday.",
				builtFor: DOCUMENT_EDITOR,
			},
			{ what: "deck", made: () => seedDeck(SIX_SLIDES), text: SIX_SLIDES, builtFor: DECK_EDITOR },
		];

		it("saves an unloaded file on shutdown even when another file still cannot be saved", async () => {
			const running = Scope.makeUnsafe();
			const live = await liveDocumentsIn(running);
			const openFile = await seed("Still open");
			const retryFile = await seed("Draft");
			const openEditor = await kimJoins(openFile.id, live);
			onTestFinished(() => openEditor.destroy());
			const leavingEditor = await kimJoins(retryFile.id, live);
			await withSavesRefused(retryFile.id, async () => {
				const storeErrors = vi.spyOn(console, "error").mockImplementation(() => {});
				try {
					firstTextOf(leavingEditor.document.getXmlFragment("default")).insert(5, " recovered");
					await reachedServer(leavingEditor);
					await until(() =>
						storeErrors.mock.calls.some(([message]) =>
							String(message).includes("Caught error during storeDocumentHooks"),
						),
					);
				} finally {
					leavingEditor.destroy();
					storeErrors.mockRestore();
				}
			});

			expect(await textIn(await liveDocumentsIn(), retryFile.id)).toBe("Draft");
			await withSavesRefused(openFile.id, async () => {
				await expect(Effect.runPromise(Scope.close(running, Exit.void))).rejects.toThrow();
				expect(await textIn(await liveDocumentsIn(), retryFile.id)).toBe("Draft recovered");
			});
		});

		it.each(unchangedFiles)(
			"gives an editor that kept a $what nobody changed the same one back after the server restarts, not a second copy",
			async ({ made: make, text, builtFor }) => {
				const made = await make();
				const firstRun = Scope.makeUnsafe();
				const kim = await kimJoins(made.id, await liveDocumentsIn(firstRun), builtFor);
				const held = kim.document;
				const shown = held.getXmlFragment("default").toString();

				// The server stops and starts again while Kim's editor stays open, holding its copy.
				await Effect.runPromise(Scope.close(firstRun, Exit.void));
				kim.destroy();
				const restarted = await liveDocumentsIn();
				const rejoined = await joinAs(
					restarted,
					await signedIn(editorId),
					made.id,
					"Kim",
					held,
					builtFor,
				);
				await reachedServer(rejoined);

				expect(held.getXmlFragment("default").toString()).toBe(shown);
				expect(await textIn(restarted, made.id)).toBe(text);
				rejoined.destroy();
			},
		);

		it.each(unchangedFiles)(
			"gives an editor that kept a $what nobody changed the same one back when it rejoins, after everyone had left",
			async ({ made: make, text, builtFor }) => {
				const made = await make();
				const live = await liveDocumentsIn();
				const kim = await kimJoins(made.id, live, builtFor);
				const held = kim.document;
				const shown = held.getXmlFragment("default").toString();

				// Kim, alone in the file, drops off and reconnects with the copy their editor kept.
				kim.destroy();
				// Long enough for the server to see that nobody is left in the file, which nothing here can watch.
				await new Promise((resolve) => setTimeout(resolve, 150));
				const rejoined = await joinAs(
					live,
					await signedIn(editorId),
					made.id,
					"Kim",
					held,
					builtFor,
				);
				await reachedServer(rejoined);

				expect(held.getXmlFragment("default").toString()).toBe(shown);
				expect(await textIn(live, made.id)).toBe(text);
				rejoined.destroy();
			},
		);
	});
});

/**
 * A member's editor in the live document of the file `fileId`, built for
 * `builtFor`: the sync client the web app uses, over a socket that goes
 * straight to `live.join`, as `principal` proves it may edit the file, in
 * place of the server's WebSocket route. It holds `document`, which an editor
 * that was in the live document before and kept its copy brings back with it.
 */
async function joinAs(
	live: LiveDocuments.Interface,
	principal: Principal,
	fileId: string,
	name: string,
	document = new Doc(),
	builtFor: LiveEditorBuiltFor = DOCUMENT_EDITOR,
	onStateless?: (payload: string) => void,
) {
	class SocketToLive extends EventTarget {
		readyState = 0;
		binaryType = "arraybuffer";
		private participant: LiveDocuments.Participant | undefined;

		constructor() {
			super();
			void runOnPostgres(
				named(principal, fileId, (acting, file) =>
					proveReachesFile(acting, file).pipe(
						Effect.flatMap((reach) =>
							live.join(reach, builtFor, {
								send: (bytes) =>
									this.dispatchEvent(new MessageEvent("message", { data: bytes.slice().buffer })),
								close: () => this.close(),
							}),
						),
					),
				),
			).then((participant) => {
				this.participant = participant;
				this.readyState = 1;
				this.dispatchEvent(new Event("open"));
			});
		}

		send(data: Uint8Array) {
			this.participant?.receive(data);
		}

		close() {
			if (this.readyState === 3) return;
			this.readyState = 3;
			this.participant?.leave();
			this.dispatchEvent(new Event("close"));
		}
	}

	const websocketProvider = new HocuspocusProviderWebsocket({
		url: "ws://live.invalid",
		WebSocketPolyfill: SocketToLive,
	});
	// The editor detaches from a supplied socket, which otherwise keeps reconnecting.
	onTestFinished(() => websocketProvider.destroy());
	const provider = new HocuspocusProvider({
		name: fileId,
		document,
		onStateless: ({ payload }) => onStateless?.(payload),
		websocketProvider,
	});
	const synced = new Promise((resolve) => provider.on("synced", resolve));
	// A provider handed its socket doesn't start listening to it by itself.
	provider.attach();
	await synced;
	provider.setAwarenessField("user", { name });
	return provider;
}

/** The first run of text in the first box on a deck's slide `index`: its title, where a member's caret would be. */
function textInSlide(fragment: XmlFragment, index: number): XmlText {
	const slide = fragment.get(index) as XmlElement;
	const firstBox = (slide.get(0) as XmlElement).get(0) as XmlElement;
	const text = (firstBox.get(0) as XmlElement).get(0);
	if (!(text instanceof XmlText)) throw new Error(`Slide ${index + 1} doesn't start with text`);
	return text;
}

/** The text on a deck's slides, each slide's run together. */
const slideTexts = (document: Doc) =>
	elementsIn(document.getXmlFragment("default"))
		.flatMap((element) => element.toArray())
		.filter((child) => child instanceof XmlText)
		.map(String)
		.join(" ");

/** Every element in shared content, depth first. */
const elementsIn = (shared: XmlFragment | XmlElement): XmlElement[] =>
	shared
		.toArray()
		.filter((child) => child instanceof XmlElement)
		.flatMap((element) => [element, ...elementsIn(element)]);

/** Waits until the server has applied every change the editor made. */
const reachedServer = (editor: HocuspocusProvider) => until(() => !editor.hasUnsyncedChanges);

/** The first run of text in the document, where a member's caret would be. */
function firstTextOf(fragment: XmlFragment): XmlText {
	const block = fragment.get(0) as XmlElement;
	const text = block.get(0);
	if (!(text instanceof XmlText)) throw new Error("The document doesn't start with text");
	return text;
}

const textOf = (document: Doc) =>
	document
		.getXmlFragment("default")
		.toArray()
		.map((block) => (block as XmlElement).toArray().join(""))
		.join("");

/** Who the member sees in the document, themselves included. */
const namesIn = (editor: HocuspocusProvider) =>
	[...(editor.awareness?.getStates().values() ?? [])]
		.map((state) => (state.user as { name: string } | undefined)?.name)
		.filter((name) => name !== undefined)
		.sort();

async function until(condition: () => boolean | undefined | Promise<boolean>) {
	const deadline = Date.now() + 5_000;
	while (!(await condition())) {
		if (Date.now() > deadline) throw new Error("Waited 5 seconds for the document to catch up");
		await new Promise((resolve) => setTimeout(resolve, 25));
	}
}
