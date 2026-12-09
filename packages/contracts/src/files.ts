import { Schema } from "effect";
import { artboardRevisionSchema } from "./boards.ts";
import { isoTimestampSchema } from "./timestamps.ts";
import { uuidSchema } from "./uuid.ts";

export const MAX_FILE_TITLE_CHARACTERS = 200;
export const MAX_FILE_CONTENT_CHARACTERS = 500_000;
/** Room for the text, pending suggestions and collaboration history in one live document. */
export const MAX_LIVE_DOCUMENT_BYTES = 4 * 1024 * 1024;

/**
 * What a file a bot writes holds, which decides how it is shown:
 * `markdown` is drawn as text; a `slides` deck as its slides, kept as HTML
 * (see `deck-html.ts`); an `html` page runs in an isolated frame.
 */
export const writtenFileKindSchema = Schema.Literals([
	"markdown",
	"slides",
	"html",
	"board",
	"design-system",
]);
export type WrittenFileKind = typeof writtenFileKindSchema.Type;

/** The kind of file that keeps a document as markdown, which bots write and members edit live. */
export const MARKDOWN_FILE_KIND = "markdown" satisfies WrittenFileKind;

/**
 * The kinds edited as ProseMirror documents
 * (see `live-document.ts`): a document kept as markdown, and a slide deck
 * kept as HTML (see `deck-html.ts`). Each holds images of its own.
 */
export const RICH_TEXT_FILE_KINDS = [
	MARKDOWN_FILE_KIND,
	"slides",
] as const satisfies readonly WrittenFileKind[];
export type RichTextFileKind = (typeof RICH_TEXT_FILE_KINDS)[number];

export const LIVE_FILE_KINDS = [...RICH_TEXT_FILE_KINDS, "board"] as const;
export type LiveFileKind = (typeof LIVE_FILE_KINDS)[number];
export const isEditedLive = <F extends { readonly kind: string }>(
	file: F,
): file is F & { readonly kind: LiveFileKind } =>
	(LIVE_FILE_KINDS as readonly string[]).includes(file.kind);

export const UNTITLED_FILE_NAMES: Record<RichTextFileKind, string> = {
	markdown: "Untitled",
	slides: "Untitled Slides",
};

/** Whether the file uses a rich-text editor. */
export const isRichTextFile = <F extends { readonly kind: string }>(
	file: F,
): file is F & { readonly kind: RichTextFileKind } =>
	(RICH_TEXT_FILE_KINDS as readonly string[]).includes(file.kind);

/**
 * What an editor joining a live file's WebSocket says it was built for, as
 * the query of the address it opens: the number of the schema it holds
 * (`liveEditorSchemaNumber` in `live-document.ts`) and the kind of file whose
 * nodes it holds. The sync layer deletes, for everyone, whatever an editor's
 * schema cannot hold, so the API lets in only an editor built for the file's
 * own.
 */
export const liveEditorQuerySchema = Schema.Struct({
	schema: Schema.FiniteFromString.check(Schema.isInt()),
	kind: Schema.Literals(LIVE_FILE_KINDS),
});
export type LiveEditorBuiltFor = typeof liveEditorQuerySchema.Type;

/**
 * The code the API closes a live file's WebSocket with when the editor that
 * opened it was built for another schema or kind than the file's (see
 * `liveEditorQuerySchema`): HTTP's Conflict, among the codes WebSocket leaves
 * to applications. A browser can't read why an upgrade was refused, nor tell
 * a refusal from the API being down, but it can read this, so the editor
 * stops and asks to be reloaded instead of connecting again.
 */
export const LIVE_EDITOR_REFUSED_CLOSE_CODE = 4409;
/** The saved version is readable, but its initial live document is too large to open. */
export const LIVE_EDITOR_TOO_LARGE_CLOSE_CODE = 4413;

export const fileTitleSchema = Schema.Trim.check(
	Schema.isMinLength(1),
	Schema.isMaxLength(MAX_FILE_TITLE_CHARACTERS),
);

export const fileContentSchema = Schema.String.check(
	Schema.isMaxLength(MAX_FILE_CONTENT_CHARACTERS),
);

/** The raster media types both documents and decks keep. */
export const RASTER_IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const;
export type RasterImageType = (typeof RASTER_IMAGE_TYPES)[number];
export const SVG_TYPE = "image/svg+xml";
/** The image media types a deck keeps, including SVG for static artwork. */
export const DECK_IMAGE_TYPES = [...RASTER_IMAGE_TYPES, SVG_TYPE] as const;
/** Accepts a media type for an image that at least one kind of live file keeps. */
export const fileImageTypeSchema = Schema.Literals(DECK_IMAGE_TYPES);
export type FileImageType = typeof fileImageTypeSchema.Type;

/**
 * imageTypeOf recognizes a raster image by the signature its bytes start with.
 * For SVG it recognizes the root element name `svg` in UTF-8 XML and leaves
 * the element's contents unchecked. It returns `undefined` if neither
 * matches. Only a deck keeps SVG.
 */
export function imageTypeOf(bytes: Uint8Array): FileImageType | undefined {
	const raster = rasterImageTypeOf(bytes);
	if (raster) return raster;
	if (!/^[\t\n\r <]/.test(UTF8.decode(bytes.subarray(0, 4)))) return undefined;
	const xml = UTF8.decode(bytes);
	const prologue = /(?:[\t\n\r ]+|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!DOCTYPE\s+[^<>]*>)/y;
	let root = 0;
	while (prologue.exec(xml)) root = prologue.lastIndex;
	return /^<(?:[^\s<>/:]+:)?svg[\t\n\r />]/.test(xml.slice(root)) ? SVG_TYPE : undefined;
}

const UTF8 = new TextDecoder();

/** Returns the raster media type whose signature matches the start of `bytes`, or `undefined` if none matches. */
export function rasterImageTypeOf(bytes: Uint8Array): RasterImageType | undefined {
	return IMAGE_SIGNATURES.find(({ parts }) =>
		parts.every(({ at, signature }) =>
			signature.every((byte, index) => bytes[at + index] === byte),
		),
	)?.type;
}

/**
 * The bytes each kind of image starts with, at their offsets. WebP's come in
 * two parts, as its container writes the file's size between them.
 */
const IMAGE_SIGNATURES: readonly {
	type: RasterImageType;
	parts: readonly { at: number; signature: readonly number[] }[];
}[] = [
	{ type: "image/png", parts: [{ at: 0, signature: [0x89, ...ascii("PNG\r\n"), 0x1a, 0x0a] }] },
	{ type: "image/jpeg", parts: [{ at: 0, signature: [0xff, 0xd8, 0xff] }] },
	{ type: "image/gif", parts: [{ at: 0, signature: ascii("GIF87a") }] },
	{ type: "image/gif", parts: [{ at: 0, signature: ascii("GIF89a") }] },
	{
		type: "image/webp",
		parts: [
			{ at: 0, signature: ascii("RIFF") },
			{ at: 8, signature: ascii("WEBP") },
		],
	},
];

function ascii(text: string): number[] {
	return [...text].map((character) => character.charCodeAt(0));
}

/** The largest image a document or deck keeps, in bytes. */
export const MAX_FILE_IMAGE_BYTES = 10 * 1024 * 1024;

/** Lifetime byte limit for distinct images uploaded to a file. Older versions can still refer to them. */
export const MAX_FILE_IMAGES_BYTES = 50 * 1024 * 1024;

/**
 * Where an image a document or deck keeps is served, under the API's base
 * path, and the address the document refers to the image by (see
 * `http/file-images.ts`).
 */
export const FILE_IMAGE_PATH = "/files/:fileId/images/:imageId";

/** The member or bot who wrote the file or version, while their name is available. */
const fileAuthorSchema = Schema.NullOr(
	Schema.Union([
		Schema.Struct({ botId: uuidSchema, name: Schema.String }),
		Schema.Struct({ memberId: uuidSchema, name: Schema.String }),
	]),
);
export type FileAuthor = typeof fileAuthorSchema.Type;

/** A written file and its current version in the project's Files. */
const listedWrittenFileSchema = Schema.Struct({
	id: uuidSchema,
	/** Null when the file was created directly in Files or its originating chat was deleted. */
	chatId: Schema.NullOr(uuidSchema),
	kind: writtenFileKindSchema,
	title: Schema.String,
	/** The number of the current version, counting from 1. */
	version: Schema.Int.check(Schema.isGreaterThan(0)),
	createdBy: fileAuthorSchema,
	createdAt: isoTimestampSchema,
	updatedAt: isoTimestampSchema,
});
export type ListedWrittenFile = typeof listedWrittenFileSchema.Type;

/** A file on a message: an `attachment` a member sent, or a `bot_attachment` a bot attached to its reply. */
export const messageFileKindSchema = Schema.Literals(["attachment", "bot_attachment"]);
export type MessageFileKind = typeof messageFileKindSchema.Type;

/** A file on a message. Its bytes are served at the chat's file address. */
const listedMessageFileSchema = Schema.Struct({
	id: uuidSchema,
	/** The chat it was sent in. */
	chatId: uuidSchema,
	kind: messageFileKindSchema,
	name: Schema.String,
	contentType: Schema.String,
	/** In bytes. */
	size: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
	/** The member who sent it, or the bot that attached it, by name; `null` once they are gone. */
	author: Schema.NullOr(Schema.String),
	createdAt: isoTimestampSchema,
	/** When it was sent, which never changes after. */
	updatedAt: isoTimestampSchema,
});
export type ListedMessageFile = typeof listedMessageFileSchema.Type;

/** A written file or a message attachment in a project's or a bot's Files. */
export const listedFileSchema = Schema.Union([listedWrittenFileSchema, listedMessageFileSchema]);
export type ListedFile = typeof listedFileSchema.Type;

/** Whether `file`, as Files lists it or as a search finds it, is one on a message. */
export function isMessageFile<File extends { readonly kind: string }>(
	file: File,
): file is Extract<File, { readonly kind: MessageFileKind }> {
	return file.kind === "attachment" || file.kind === "bot_attachment";
}

export const listedFileVersionSchema = Schema.Struct({
	number: Schema.Int.check(Schema.isGreaterThan(0)),
	author: fileAuthorSchema,
	createdAt: isoTimestampSchema,
});
export type ListedFileVersion = typeof listedFileVersionSchema.Type;

/** A written file as of one version, with that version's content. */
export const writtenFileSchema = Schema.Struct({
	...listedWrittenFileSchema.fields,
	/** The viewing member's last edit chat for a live file with no originating chat. */
	lastEditChatId: Schema.optionalKey(uuidSchema),
	content: Schema.String,
	/** The outside event that started the run where the file was written. */
	outsideRun: Schema.optionalKey(Schema.Literals(["github", "webhook"])),
	shownVersion: listedFileVersionSchema,
});
export type WrittenFile = typeof writtenFileSchema.Type;

export const FILE_LIST_TOOL = "file_list";
export const FILE_READ_TOOL = "file_read";
export const FILE_WRITE_TOOL = "file_write";
export const FILE_EDIT_TOOL = "file_edit";
/** The tools whose completed calls can write a file version. */
export const FILE_WRITING_TOOLS: ReadonlySet<string> = new Set([
	FILE_WRITE_TOOL,
	FILE_EDIT_TOOL,
	"board_create",
	"artboard_write",
	"artboard_edit",
	"board_arrange",
]);

export const FILE_TOOLS: ReadonlySet<string> = new Set([
	FILE_LIST_TOOL,
	FILE_READ_TOOL,
	"artboard_read",
	...FILE_WRITING_TOOLS,
]);

/**
 * What a call to one of `FILE_WRITING_TOOLS` returns when it writes a
 * version: the file, at the version it wrote. Only this outcome writes one,
 * so it alone shows a file under the reply that made it.
 */
export const fileWrittenSchema = Schema.Struct({
	status: Schema.Literal("written"),
	fileId: uuidSchema,
	kind: writtenFileKindSchema,
	title: Schema.String,
	version: Schema.Int.check(Schema.isGreaterThan(0)),
});

/**
 * What a call to one of `FILE_WRITING_TOOLS` returns for a change that
 * writes no version: `suggested`, as the turn answers an edit request, so the
 * change waits in the live document as one suggestion for a member to accept
 * or undo; or `unchanged`, as it asks for nothing a live document or a deck
 * doesn't hold already. `note` tells the model what happened and what to do
 * next.
 */
const fileNotWrittenSchema = Schema.Struct({
	status: Schema.Literals(["suggested", "unchanged"]),
	note: Schema.String,
});

/**
 * What a call to one of `FILE_WRITING_TOOLS` returns, which the model is
 * told and which is recorded as the call's output: a version written, with a
 * `note` when there is more to tell the model than the version says, as the
 * pictures an edit embedded, and, for a change to one artboard of a board,
 * that artboard's id and the revision it now shows, for the bot to name in
 * its next change; or a change that wrote none.
 */
export const fileWriteOutcomeSchema = Schema.Union([
	Schema.Struct({
		...fileWrittenSchema.fields,
		note: Schema.optionalKey(Schema.String),
		artboard: Schema.optionalKey(
			Schema.Struct({ id: uuidSchema, revision: artboardRevisionSchema }),
		),
	}),
	fileNotWrittenSchema,
]);
export type FileWriteOutcome = typeof fileWriteOutcomeSchema.Type;
