import { Schema } from "effect";
import { isoTimestampSchema } from "./timestamps.ts";
import { uuidSchema } from "./uuid.ts";

const MAX_FILE_TITLE_CHARACTERS = 200;
export const MAX_FILE_CONTENT_CHARACTERS = 500_000;

/**
 * What a file a bot writes holds, which decides how it is shown:
 * `markdown` is drawn as text; an `html` page runs in an isolated frame.
 */
export const writtenFileKindSchema = Schema.Literals(["markdown", "html"]);
export type WrittenFileKind = typeof writtenFileKindSchema.Type;

export const fileTitleSchema = Schema.Trim.check(
	Schema.isMinLength(1),
	Schema.isMaxLength(MAX_FILE_TITLE_CHARACTERS),
);

export const fileContentSchema = Schema.String.check(
	Schema.isMaxLength(MAX_FILE_CONTENT_CHARACTERS),
);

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

/**
 * A file on a message: an `attachment` a member sent, or a `bot_attachment`
 * a bot attached to its reply. Its bytes are served at the chat's file address.
 */
const listedMessageFileSchema = Schema.Struct({
	id: uuidSchema,
	/** The chat it was sent in. */
	chatId: uuidSchema,
	kind: Schema.Literals(["attachment", "bot_attachment"]),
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

export function isMessageFile(file: ListedFile): file is ListedMessageFile {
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
export const FILE_TOOLS: ReadonlySet<string> = new Set([
	FILE_LIST_TOOL,
	FILE_READ_TOOL,
	FILE_WRITE_TOOL,
	FILE_EDIT_TOOL,
]);

/** The tools whose completed calls write a file, returning what `fileWrittenSchema` reads. */
export const FILE_WRITING_TOOLS: ReadonlySet<string> = new Set([FILE_WRITE_TOOL, FILE_EDIT_TOOL]);

/**
 * What a call to one of `FILE_WRITING_TOOLS` returns when it writes: the
 * file, at the version it wrote. The model is told this, and it is recorded
 * as the call's output.
 */
export const fileWrittenSchema = Schema.Struct({
	status: Schema.Literal("written"),
	fileId: uuidSchema,
	kind: writtenFileKindSchema,
	title: Schema.String,
	version: Schema.Int.check(Schema.isGreaterThan(0)),
});
export type FileWritten = typeof fileWrittenSchema.Type;
