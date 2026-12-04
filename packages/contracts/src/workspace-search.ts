import { Schema } from "effect";
import { messageFileKindSchema, writtenFileKindSchema } from "./files.ts";
import { isoTimestampSchema } from "./timestamps.ts";
import { uuidSchema } from "./uuid.ts";

/** The fewest characters a search looks for: one alone is in nearly every name. */
const MIN_SEARCH_CHARACTERS = 2;
const MAX_SEARCH_CHARACTERS = 200;

/** What a member typed to search for, trimmed. */
export const workspaceSearchQuerySchema = Schema.Trim.check(
	Schema.isMinLength(MIN_SEARCH_CHARACTERS),
	Schema.isMaxLength(MAX_SEARCH_CHARACTERS),
	// Postgres refuses a NUL in text, so a search holding one could only fail.
	Schema.makeFilter((query) => !query.includes("\u0000"), {
		message: "Expected no NUL characters",
	}),
).annotate({
	description: `Words to look for, like "launch plan": at least ${MIN_SEARCH_CHARACTERS} characters.`,
});

/** One of a project's chats, found by its title or by who has taken part in it. */
const foundChatSchema = Schema.Struct({
	id: uuidSchema,
	/** The project it is in: a bot's chats are its default project's. */
	projectId: uuidSchema,
	title: Schema.String,
	/** When somebody marked it resolved; null while it is open. */
	resolvedAt: Schema.NullOr(isoTimestampSchema),
});

/** An automation, found by its name. */
const foundAutomationSchema = Schema.Struct({
	id: uuidSchema,
	projectId: uuidSchema,
	name: Schema.String,
});

/** A file a bot wrote, in its project's Files, found by its title. */
const foundWrittenFileSchema = Schema.Struct({
	id: uuidSchema,
	/** The project whose Files list it. */
	projectId: uuidSchema,
	kind: writtenFileKindSchema,
	/** Its title. */
	name: Schema.String,
});

/** A file on a message, in its project's Files, found by the name it was sent with. */
const foundMessageFileSchema = Schema.Struct({
	id: uuidSchema,
	/** The project whose Files list it. */
	projectId: uuidSchema,
	/** The chat it was sent in, which serves it. */
	chatId: uuidSchema,
	kind: messageFileKindSchema,
	name: Schema.String,
});

/** A file in a project's Files: one a bot wrote, or one on a message (see `isMessageFile`). */
const foundFileSchema = Schema.Union([foundWrittenFileSchema, foundMessageFileSchema]);

/** What a search of a workspace found, each kind best first. */
export const workspaceSearchResultsSchema = Schema.Struct({
	chats: Schema.Array(foundChatSchema),
	automations: Schema.Array(foundAutomationSchema),
	files: Schema.Array(foundFileSchema),
});

export type WorkspaceSearchResults = typeof workspaceSearchResultsSchema.Type;
