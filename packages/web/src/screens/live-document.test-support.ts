import { createHash } from "node:crypto";
import { Server } from "@hocuspocus/server";
import {
	imageTypeOf,
	LIVE_EDITOR_REFUSED_CLOSE_CODE,
	liveEditorQuerySchema,
	MARKDOWN_FILE_KIND,
	type RichTextFileKind,
} from "@sugabots/contracts";
import { fileImageAddress, fileImageIds } from "@sugabots/contracts/http";
import { seedLiveBoard } from "@sugabots/contracts/live-board";
import {
	LIVE_DOCUMENT_CONTENT,
	LIVE_DOCUMENT_EDIT_REQUESTS,
	LIVE_DOCUMENT_PARTICIPANT,
	LIVE_FILE_SIZE_LIMIT_REACHED,
	liveEditorSchemaNumber,
	SUGGESTED_DELETION,
	SUGGESTED_INSERTION,
	suggestionsAsAttributes,
} from "@sugabots/contracts/live-document";
import {
	documentFromMarkdown,
	liveDocumentSchema,
	markdownOfDocument,
	textOfLiveDocument,
} from "@sugabots/contracts/live-document-text";
import type { BoxRole } from "@sugabots/contracts/slide-box";
import { defaultFrameOf, type SlideLayout } from "@sugabots/contracts/slide-layouts";
import type { Node } from "@tiptap/pm/model";
import { Transform } from "@tiptap/pm/transform";
import {
	prosemirrorToYXmlFragment,
	updateYFragment,
	yXmlFragmentToProseMirrorRootNode,
} from "@tiptap/y-tiptap";
import { Option, Schema } from "effect";
import { WebSocketServer } from "ws";
import { applyUpdate, encodeStateAsUpdate, XmlElement } from "yjs";
import { festivalBoard } from "./board-story.test-support.ts";

/*
 * A sync server standing in for the API's live document route in
 * `live-document.test.tsx`, run as its own process because a server can't
 * share one with jsdom's globals. It holds each document or deck asked for,
 * does to one what the test asks, and keeps the images an editor uploads, as
 * the API's image route does: refusing one whose bytes aren't the kind it
 * says it is, and keeping none for one document, as if the API couldn't be
 * reached. As the API does, it refuses an editor built for another schema or
 * kind than the file's, and refuses a member who may not edit the file
 * before the socket opens.
 */

/** An image upload's path, holding the file's id. */
const IMAGE_UPLOAD = /^\/api\/files\/([^/?]+)\/images\?/;

/** A live document route's path, holding the file's id. */
const LIVE_ROUTE = /^\/api\/files\/([^/?]+)\/live\?/;

/** The document whose images the stand-in never keeps. */
const UNREACHABLE_FILE_ID = "0199a3a0-0000-7000-8000-000000000005";

/** The document the stand-in refuses to let the member edit, as the API does a member who may not. */
const FORBIDDEN_FILE_ID = "0199a3a0-0000-7000-8000-0000000000f0";

/** The files the stand-in holds as decks. Every other one is a markdown file. */
const DECK_IDS = new Set([
	"0199a3a0-0000-7000-8000-0000000000d0",
	"0199a3a0-0000-7000-8000-0000000000d1",
	"0199a3a0-0000-7000-8000-0000000000d2",
	"0199a3a0-0000-7000-8000-0000000000d3",
	"0199a3a0-0000-7000-8000-0000000000d4",
	"0199a3a0-0000-7000-8000-0000000000d5",
	"0199a3a0-0000-7000-8000-0000000000d6",
	"0199a3a0-0000-7000-8000-0000000000d7",
	"0199a3a0-0000-7000-8000-0000000000d9",
	"0199a3a0-0000-7000-8000-0000000000da",
	"0199a3a0-0000-7000-8000-0000000000dc",
	"0199a3a0-0000-7000-8000-0000000000dd",
	"0199a3a0-0000-7000-8000-0000000000de",
]);

/** The files the stand-in lets the member read but not edit, as the API does a member who may not change them. */
const READ_ONLY_IDS = new Set([
	"0199a3a0-0000-7000-8000-0000000000f1",
	"0199a3a0-0000-7000-8000-0000000000d3",
	"0199a3a0-0000-7000-8000-0000000000f2",
]);

const BOARD_ID = "0199a3a0-0000-7000-8000-0000000000b0";
const richTextKindOf = (fileId: string): RichTextFileKind =>
	DECK_IDS.has(fileId) ? "slides" : MARKDOWN_FILE_KIND;

/**
 * A slide of `layout` holding a box for each of `boxes`' roles, where the
 * layout places a box of that role, holding its block, and empty notes, as a
 * new slide of the layout holds them once typed in.
 */
const slideHolding = (layout: SlideLayout, boxes: { role: BoxRole; block: object }[]) => ({
	type: "slide",
	attrs: { layout },
	content: [
		{
			type: "slideBody",
			content: boxes.map(({ role, block }) => ({
				type: "slideBox",
				attrs: { role, frame: defaultFrameOf(role, layout) },
				content: [block],
			})),
		},
		{ type: "speakerNotes", content: [{ type: "paragraph" }] },
	],
});

const words = (text: string) => [{ type: "text", text }];

/** What the stand-in holds of each kind of file before anybody changes it. */
const STARTING_CONTENT: Record<RichTextFileKind, () => Node> = {
	[MARKDOWN_FILE_KIND]: () => documentFromMarkdown("# Launch plan\n\nShip on Friday."),
	slides: () =>
		liveDocumentSchema("slides").nodeFromJSON({
			type: "doc",
			content: [
				slideHolding("title", [
					{
						role: "title",
						block: { type: "heading", attrs: { level: 1 }, content: words("Launch review") },
					},
				]),
				slideHolding("bullets", [
					{
						role: "title",
						block: { type: "heading", attrs: { level: 2 }, content: words("Goals") },
					},
					{
						role: "body",
						block: {
							type: "bulletList",
							content: [
								{
									type: "listItem",
									content: [{ type: "paragraph", content: words("Ship on Friday") }],
								},
							],
						},
					},
				]),
			],
		}),
};

/** How many editors each file's route has refused. */
const refusals = new Map<string, number>();

/** Opens the socket of an editor it refuses, only to close it saying why. */
const refusing = new WebSocketServer({ noServer: true });

const decodeBuiltFor = Schema.decodeUnknownOption(liveEditorQuerySchema);

const savedDocuments = new Map<string, Uint8Array>();
const refuseNextEditForSize = new Set<string>();
const server = new Server({
	port: 0,
	address: "127.0.0.1",
	quiet: true,
	onConnect: async ({ documentName, connectionConfig }) => {
		connectionConfig.readOnly = READ_ONLY_IDS.has(documentName);
	},
	beforeSync: async ({ documentName, connection }) => {
		if (!refuseNextEditForSize.delete(documentName)) return;
		connection.readOnly = true;
		connection.sendStateless(LIVE_FILE_SIZE_LIMIT_REACHED);
	},
	onLoadDocument: async ({ documentName, document }) => {
		const saved = savedDocuments.get(documentName);
		if (saved) {
			applyUpdate(document, saved);
			return;
		}
		if (documentName === BOARD_ID) return seedLiveBoard(document, festivalBoard);
		prosemirrorToYXmlFragment(
			STARTING_CONTENT[richTextKindOf(documentName)](),
			document.getXmlFragment(LIVE_DOCUMENT_CONTENT),
		);
	},
	onStoreDocument: async ({ documentName, document }) => {
		savedDocuments.set(documentName, encodeStateAsUpdate(document));
	},
	onUpgrade: async ({ request, socket, head }) => {
		const [, fileId = ""] = LIVE_ROUTE.exec(request.url ?? "") ?? [];
		if (fileId === FORBIDDEN_FILE_ID) {
			socket.once("error", () => socket.destroy());
			socket.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n");
			// Refusing with nothing is how a hook says it has answered the request itself.
			return Promise.reject();
		}
		const query = new URL(request.url ?? "", "http://stand-in").searchParams;
		const builtFor = decodeBuiltFor(Object.fromEntries(query));
		const fits = Option.exists(
			builtFor,
			({ schema, kind }) =>
				schema === liveEditorSchemaNumber(kind) &&
				kind === (fileId === BOARD_ID ? "board" : richTextKindOf(fileId)),
		);
		if (fits) return;
		refusals.set(fileId, (refusals.get(fileId) ?? 0) + 1);
		refusing.handleUpgrade(request, socket, head, (refused) =>
			refused.close(LIVE_EDITOR_REFUSED_CLOSE_CODE),
		);
		return Promise.reject();
	},
	onRequest: async ({ request, response }) => {
		const [, fileId] = IMAGE_UPLOAD.exec(request.url ?? "") ?? [];
		if (request.method !== "POST" || !fileId) return;
		const chunks: Buffer[] = [];
		for await (const chunk of request) chunks.push(chunk);
		const bytes = Buffer.concat(chunks);
		const imageId = createHash("sha256").update(bytes).digest("hex");
		const image = fileImageIds({ fileId, imageId });
		const type = new URL(request.url ?? "", "http://stand-in").searchParams.get("type");
		if (fileId === UNREACHABLE_FILE_ID || !image) {
			response.writeHead(503);
			response.end();
		} else if (imageTypeOf(bytes) !== type) {
			response.writeHead(400);
			response.end();
		} else {
			response.writeHead(201, { "content-type": "application/json" });
			response.end(JSON.stringify({ address: fileImageAddress(image) }));
		}
		// Refusing with nothing is how a hook says it has answered the request itself.
		return Promise.reject();
	},
});

/**
 * What the test asks of the document: a bot's rewrite, or one to `markdown`,
 * a suggestion, a block no editor here can hold, how many blocks it has, what
 * it holds as markdown or as plain text, the edit requests it records, or how
 * many editors its route has refused.
 */
type Asked = { fileId: string } & (
	| { ask: "record request"; messageId: string; instruction: string }
	| { ask: "rewrite"; markdown?: string }
	| { ask: "suggest"; suggestionId: string; before: string; after: string }
	| {
			ask:
				| "unknown block"
				| "count blocks"
				| "markdown"
				| "text"
				| "html"
				| "edit requests"
				| "refuse next edit for size"
				| "count refusals";
	  }
);

/**
 * `document` with the first `before` in it replaced with `after` as the
 * suggestion `suggestionId`, as a bot's answer to an edit request or a
 * member's change while suggesting is written, waiting to be accepted or undone.
 */
function withSuggestion(
	document: Node,
	{ suggestionId, before, after }: { suggestionId: string; before: string; after: string },
): Node {
	let from = -1;
	document.descendants((node, position) => {
		const at = node.isText ? (node.text ?? "").indexOf(before) : -1;
		if (from === -1 && at !== -1) from = position + at;
		return from === -1;
	});
	if (from === -1) throw new Error(`The document has no "${before}" to suggest a change to`);
	const { schema } = document.type;
	const to = from + before.length;
	return new Transform(document)
		.addMark(from, to, schema.mark(SUGGESTED_DELETION, { id: suggestionId }))
		.insert(to, schema.text(after, [schema.mark(SUGGESTED_INSERTION, { id: suggestionId })])).doc;
}

process.on("message", async (request: Asked) => {
	const { fileId, ask } = request;
	if (ask === "count refusals") {
		return void process.send?.({ refusals: refusals.get(fileId) ?? 0 });
	}
	if (ask === "refuse next edit for size") {
		refuseNextEditForSize.add(fileId);
		return void process.send?.("ready");
	}
	// The document as the stand-in holds it, opened without a socket, as a bot's change reaches it.
	const direct = await server.hocuspocus.openDirectConnection(fileId);
	await direct
		.transact((document) => {
			const content = document.getXmlFragment(LIVE_DOCUMENT_CONTENT);
			if (ask === "count blocks") return void process.send?.({ blocks: content.length });
			if (ask === "markdown") {
				const node = yXmlFragmentToProseMirrorRootNode(
					content,
					liveDocumentSchema(MARKDOWN_FILE_KIND),
				);
				return void process.send?.({ markdown: markdownOfDocument(node) });
			}
			const live = () =>
				yXmlFragmentToProseMirrorRootNode(content, liveDocumentSchema(richTextKindOf(fileId)));
			if (ask === "text") {
				const node = live();
				return void process.send?.({ text: node.textBetween(0, node.content.size, "\n") });
			}
			if (ask === "html") return void process.send?.({ html: textOfLiveDocument(live()) });
			if (request.ask === "suggest") {
				updateYFragment(
					document,
					content,
					suggestionsAsAttributes(withSuggestion(live(), request)),
					{
						mapping: new Map(),
						isOMark: new Map(),
					},
				);
				return void process.send?.("suggested");
			}
			if (ask === "record request") {
				document.getMap(LIVE_DOCUMENT_EDIT_REQUESTS).set(request.messageId, {
					bot: "Planner",
					instruction: request.instruction,
					answered: false,
				});
				return void process.send?.("recorded");
			}
			if (ask === "edit requests") {
				return void process.send?.({
					requests: document.getMap(LIVE_DOCUMENT_EDIT_REQUESTS).toJSON(),
				});
			}
			if (ask === "unknown block") return void content.push([new XmlElement("fromANewerVersion")]);
			if (request.ask !== "rewrite") return;
			document.awareness.setLocalState({
				[LIVE_DOCUMENT_PARTICIPANT]: {
					name: "Planner",
					color: "#0d9488",
					bot: { color: "green", eyes: "pill", shape: "circle" },
				},
			});
			updateYFragment(
				document,
				content,
				documentFromMarkdown(request.markdown ?? "# Launch plan\n\nShip on Monday."),
				{ mapping: new Map(), isOMark: new Map() },
			);
		})
		.finally(() => direct.disconnect());
});

process.once("disconnect", () => void server.destroy());
await server.listen();
process.send?.(server.address.port);
