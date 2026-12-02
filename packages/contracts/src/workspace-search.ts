import { Schema } from "effect";
import { messageFileKindSchema, writtenFileKindSchema } from "./files.ts";
import { isoTimestampSchema } from "./timestamps.ts";
import { uuidSchema } from "./uuid.ts";

/** The fewest characters a search looks for: one alone is in nearly every name. */
export const MIN_SEARCH_CHARACTERS = 2;
/** The most characters a search looks for. */
export const MAX_SEARCH_CHARACTERS = 200;

/**
 * What a member or a bot typed to search for; the search trims it. Its
 * description comes before its checks, which no JSON schema can show, so a
 * bot's tool still shows it.
 */
export const workspaceSearchQuerySchema = Schema.String.annotate({
	description: `Words to look for, like "launch plan": ${MIN_SEARCH_CHARACTERS} to ${MAX_SEARCH_CHARACTERS} characters.`,
}).check(
	Schema.makeFilter(
		(query) => {
			const length = query.trim().length;
			return length >= MIN_SEARCH_CHARACTERS && length <= MAX_SEARCH_CHARACTERS;
		},
		{
			message: `Expected ${MIN_SEARCH_CHARACTERS} to ${MAX_SEARCH_CHARACTERS} characters, not counting spaces at either end`,
		},
	),
	// Postgres refuses a NUL in text, so a search holding one could only fail.
	Schema.makeFilter((query) => !query.includes("\u0000"), {
		message: "Expected no NUL characters",
	}),
);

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

/** The most earlier runs a found run's message counts. */
export const EARLIER_RUNS_COUNTED = 50;

/** The most of a found chat's matching messages a search counts. */
export const MATCHES_COUNTED = 50;

/** A message that says what was searched for: who wrote it, when, and the words around the match. */
const foundMatchFields = {
	id: uuidSchema,
	/** A member's or bot's name, or for what started a run, the automation's. */
	author: Schema.String,
	at: isoTimestampSchema,
	/** The words around the first that matched, or its start when none matched as written. */
	excerpt: Schema.String,
};

/**
 * One of a project's chats or an automation's feed whose messages say what
 * was searched for, found once, with its newest matches: each opens it there.
 */
const foundChatMessagesSchema = Schema.Struct({
	kind: Schema.Literal("chat"),
	projectId: uuidSchema,
	chatId: uuidSchema,
	chatTitle: Schema.String,
	/** Its newest matches, as many as a search shows of a chat, newest first. */
	matches: Schema.NonEmptyArray(Schema.Struct(foundMatchFields)),
	/** How many of its messages match, counting no more than `MATCHES_COUNTED`. */
	matchCount: Schema.Int.check(
		Schema.isGreaterThanOrEqualTo(1),
		Schema.isLessThanOrEqualTo(MATCHES_COUNTED),
	),
	/**
	 * Whether more may match than `matchCount` counts: more than
	 * `MATCHES_COUNTED` did, or the search read only the newest of many matches.
	 */
	moreMatches: Schema.Boolean,
});

/**
 * A message from an automation's runs, found once for the automation: from
 * the newest run that matched, which its feed opens at.
 */
const foundRunMessageSchema = Schema.Struct({
	kind: Schema.Literal("run"),
	...foundMatchFields,
	projectId: uuidSchema,
	/** The automation's feed, which it opens in. */
	chatId: uuidSchema,
	automationId: uuidSchema,
	automationName: Schema.String,
	/** The run's own chat, which the feed opens at. */
	runChatId: uuidSchema,
	/** How many of the automation's earlier runs matched too, counting no more than `EARLIER_RUNS_COUNTED`. */
	earlierRuns: Schema.Int.check(
		Schema.isGreaterThanOrEqualTo(0),
		Schema.isLessThanOrEqualTo(EARLIER_RUNS_COUNTED),
	),
	/** Whether more earlier runs matched than `earlierRuns` counts. */
	moreEarlierRuns: Schema.Boolean,
});

/** What a search of a workspace found, each kind best first. */
export const workspaceSearchResultsSchema = Schema.Struct({
	chats: Schema.Array(foundChatSchema),
	messages: Schema.Array(Schema.Union([foundChatMessagesSchema, foundRunMessageSchema])),
	automations: Schema.Array(foundAutomationSchema),
	files: Schema.Array(foundFileSchema),
});

export type WorkspaceSearchResults = typeof workspaceSearchResultsSchema.Type;
