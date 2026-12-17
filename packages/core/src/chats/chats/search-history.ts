import type { OutputOf } from "@sugabots/contracts/operations";
import { HISTORY_SEARCH_MAX_MATCHES } from "@sugabots/contracts/operations/chat-reads";
import {
	and,
	asc,
	desc,
	eq,
	exists,
	gte,
	inArray,
	lt,
	ne,
	or,
	type SQL,
	type SQLWrapper,
	sql,
} from "drizzle-orm";
import { DateTime, Effect } from "effect";
import { type Database, type Executor, query } from "../../database/database.ts";
import {
	bot,
	chatCompaction,
	chatFile,
	type MessageRow,
	member,
	message,
	placedChat,
} from "../../database/schema.ts";
import { among, escapeLike, outerColumn } from "../../database/sql.ts";
import type { Approved } from "../../proofs/approved.ts";
import type { ReachSet } from "../../proofs/reach-set.ts";
import type { ReachesChat } from "../../proofs/reaches-chat.ts";
import { loadFileParts } from "../store/file-parts.ts";
import { describeAttachment, formatHistoryTime } from "../store/message-text.ts";
import { type ParticipantRow, participantColumns, toMessage } from "../store/participants.ts";

/** Enough of a message to answer from; the whole of a long one would crowd out the others. */
const MATCH_CHARACTERS = 1_500;

export const EMPTY_HISTORY_SEARCH = "Give words to look for, a time range, or both.";

type HistorySearchResult = OutputOf<"chats.searchHistory">;
type HistoryMatch = Extract<HistorySearchResult, { messages: unknown }>["messages"][number];

type HistoryScope<P, Location> =
	| { kind: "chat"; reach: ReachesChat<P, Location> }
	| { kind: "all"; reach: ReachSet<P, Location> };

export const searchHistory = Effect.fn("ChatHistory.searchHistory")(function* <P, Location, X>(
	scope: HistoryScope<P, Location>,
	approved: Approved<P, X, [Location], "chats.searchHistory">,
): Effect.fn.Return<HistorySearchResult, never, Database> {
	const { query: words, after, before } = approved.input;
	if (!words && !after && !before) {
		return { refused: EMPTY_HISTORY_SEARCH };
	}
	const principal = approved.principal.value;
	const turnBot =
		principal._tag === "BotForAsker" || principal._tag === "AutomationRun" ? principal : undefined;
	const searchesCurrentChat =
		turnBot !== undefined && (scope.kind === "all" || scope.reach.chat.value === turnBot.chat);
	const [current] = searchesCurrentChat
		? yield* query((db) =>
				db
					.select({ keptFrom: chatCompaction.keptFrom, usesComputer: bot.usesComputer })
					.from(bot)
					.leftJoin(chatCompaction, eq(chatCompaction.chatId, turnBot.chat))
					.where(eq(bot.id, turnBot.bot)),
			)
		: [];
	if (searchesCurrentChat && scope.kind === "chat" && !current?.keptFrom) {
		return {
			refused: "You have the whole history here already; there is nothing older to search.",
		};
	}

	const historyLimit = searchesCurrentChat
		? outsideTurnPrompt(message, turnBot.chat, current?.keptFrom)
		: undefined;
	const matching = words ? wordMatch(words, scope.kind) : undefined;
	const complete = sql`${message.status} = 'complete'`;
	const eligibleChat =
		scope.kind === "all"
			? and(
					eq(placedChat.workspaceId, scope.reach.workspace.value),
					scope.reach.reachesChat(placedChat),
				)
			: eq(placedChat.id, scope.reach.chat.value);
	// Read first, so each match branch reads only these chats' messages.
	const reachedChats =
		scope.kind === "all" && matching
			? yield* query((db) => db.select({ id: placedChat.id }).from(placedChat).where(eligibleChat))
			: undefined;
	if (reachedChats?.length === 0) return { messages: [], more: false };
	const inReachedChat = reachedChats
		? among(
				message.chatId,
				reachedChats.map(({ id }) => id),
			)
		: undefined;
	const eligibleMessage = and(
		inReachedChat,
		complete,
		historyLimit,
		before ? lt(message.createdAt, DateTime.toDate(DateTime.makeUnsafe(before))) : undefined,
		after ? gte(message.createdAt, DateTime.toDate(DateTime.makeUnsafe(after))) : undefined,
	);
	const rows = yield* query((db) => {
		const selection = db
			.select({ message, ...participantColumns })
			.from(message)
			.leftJoin(member, eq(member.id, message.authorMemberId))
			.leftJoin(bot, eq(bot.id, message.authorBotId))
			.$dynamic();
		const matchingMessage =
			matching &&
			(inReachedChat && matching.fileName
				? inArray(message.id, matchAcrossChats(db, matching, eligibleMessage))
				: matchInChat(db, matching));
		const selected = inReachedChat
			? selection.where(and(eligibleMessage, matchingMessage))
			: selection
					.innerJoin(placedChat, eq(placedChat.id, message.chatId))
					.where(and(eligibleChat, eligibleMessage, matchingMessage));
		return selected
			.orderBy(
				...(matching
					? [...matching.best, desc(message.createdAt), desc(messageRowId)]
					: [asc(message.createdAt), asc(message.id)]),
			)
			.limit(HISTORY_SEARCH_MAX_MATCHES + 1);
	});
	const returned = rows.slice(0, HISTORY_SEARCH_MAX_MATCHES);
	// Each message lists the files it carried, so a file found this way can be read again.
	const files = yield* query((db) =>
		loadFileParts(
			db,
			returned.map(({ message: row }) => row.id),
		),
	);
	return {
		messages: returned.map(({ message: row, ...author }) => {
			const usesComputer = current?.usesComputer === true && row.chatId === turnBot?.chat;
			const match = toHistoryMatch(
				row,
				author,
				(files.get(row.id) ?? []).map((file) => describeAttachment(file, { usesComputer })),
			);
			return scope.kind === "all" ? { ...match, chatId: row.chatId } : match;
		}),
		more: rows.length > HISTORY_SEARCH_MAX_MATCHES,
	};
});

/**
 * SQL for "a turn in the chat `chatId` finds the message or file `row` only
 * by searching": one in another chat, or in its own from before `keptFrom`,
 * where the chat's history stops being kept word for word in the turn's
 * prompt. The rest of its own chat the turn already reads, and searching it
 * again could hand the turn what was posted for one after it.
 */
export function outsideTurnPrompt(
	row: { readonly chatId: SQLWrapper; readonly createdAt: SQLWrapper },
	chatId: string,
	keptFrom: Date | null | undefined,
) {
	return or(
		ne(row.chatId, chatId),
		keptFrom ? sql<boolean>`${row.createdAt} < ${keptFrom.getTime()}` : undefined,
	);
}

/**
 * A found message as a bot is given it: who wrote it, when, and what it said,
 * cut short when long, followed by a line for each file it carried.
 */
function toHistoryMatch(
	row: MessageRow,
	author: ParticipantRow,
	attachmentLines: readonly string[],
): HistoryMatch {
	const found = toMessage(row, author);
	const said =
		row.content.length <= MATCH_CHARACTERS
			? row.content
			: `${row.content.slice(0, MATCH_CHARACTERS)}…`;
	return {
		author:
			found.author.kind === "automation_trigger" ? found.author.automationName : found.author.name,
		at: formatHistoryTime(row.createdAt),
		text: [said, ...attachmentLines].filter((line) => line !== "").join("\n"),
	};
}

/**
 * Which messages match `words`, and how to put the best first. Each word is
 * looked for as written (see `searchTerms`): nothing is search syntax, so `OR`
 * and a leading `-` are words like any other. Two ways, either of which will do:
 *
 * - Full-text, stemmed and without stop words, so "hotels" finds "hotel" and a
 *   word English rules would drop (German "was") still matches as written.
 * - Every word as a substring, including words inside unsegmented text.
 *   Across chats, at least one word must be long enough for a substring search.
 *
 * Full-text matches come first, those where the words occur most often
 * first; substring-only matches follow.
 * Each is looked up in its own full-text index of `message.content`
 * (`message_search` and `message_search_trigram`), which hold every complete
 * message, for each message of the chats searched: reading every match in the
 * indexes would read other workspaces' too. The workspace search matches
 * messages the same way.
 */
export function wordMatch(words: string, scope: "chat" | "all") {
	const terms = searchTerms(words);
	const longTerms = terms.filter((term) => term.length >= MIN_CROSS_CHAT_SUBSTRING_CHARACTERS);
	const shortTerms = terms.filter((term) => term.length < MIN_CROSS_CHAT_SUBSTRING_CHARACTERS);
	const fullTextWords = terms.flatMap(wordsOf);
	const wordsQuery = fullTextQuery(fullTextWords);
	const fullText = (
		wordsQuery ? indexedMatch("message_search", wordsQuery) : sql<boolean>`0`
	).mapWith(Boolean);
	// The trigram index finds substrings of three characters or more, ignoring case.
	const substrings = fullTextQuery(longTerms);
	const longWords = substrings ? indexedMatch("message_search_trigram", substrings) : undefined;
	const shortWords = holdsEvery(message.content, shortTerms);
	// Require short identifiers in full-text matches too, which may find a longer form of them.
	const text =
		scope === "chat" && !longWords && shortWords
			? shortWords
			: and(shortWords, or(longWords, fullText));
	// How often the words occur, however long the message: BM25 would put short messages
	// first, and equal matches are meant to fall back to the newest.
	const occurrences = sql`length(highlight(message_search, 0, ${OCCURRENCE_MARK}, ''))
		- length(message_search.content)`;
	const rank = wordsQuery
		? sql<number>`coalesce(${fromMessageIndex("message_search", wordsQuery, occurrences)}, 0)`.mapWith(
				Number,
			)
		: sql<number>`0`.mapWith(Number);
	return {
		shortTerms,
		longTerms,
		/** The words a full-text match needs, each of which `fullTextQuery` makes one phrase. */
		fullTextWords,
		text,
		fileName: holdsEvery(chatFile.name, terms),
		fullText,
		rank,
		best: [desc(fullText), desc(rank)],
	};
}

/** SQL for "the message is one `fullTextIndex` finds for `matchQuery`". */
function indexedMatch(
	fullTextIndex: "message_search" | "message_search_trigram",
	matchQuery: string,
) {
	return sql<boolean>`exists ${fromMessageIndex(fullTextIndex, matchQuery, sql`1`)}`;
}

/**
 * SQL for `selected`, in parentheses, from the message's row of
 * `fullTextIndex` when it matches `matchQuery`; null when it doesn't, or the
 * message isn't indexed. The row is joined, not looked up by a subquery: FTS5
 * takes `rowid = null` as no constraint at all, and would match every row.
 */
export function fromMessageIndex(
	fullTextIndex: "message_search" | "message_search_trigram",
	matchQuery: string | SQL,
	selected: SQL,
) {
	const index = sql.identifier(fullTextIndex);
	return sql`(
		select ${selected} from message_search_row
		inner join ${index} on ${index}.rowid = message_search_row.rowid
		where message_search_row.message_id = ${outerColumn(message.id)} and ${index} match ${matchQuery}
	)`;
}

/**
 * An FTS5 query for text holding every one of `phrases`, each quoted so that
 * nothing in it is query syntax; none when there are none.
 */
function fullTextQuery(phrases: readonly string[]): string | undefined {
	if (phrases.length === 0) return undefined;
	return phrases.map(fullTextPhrase).join(" ");
}

/** `phrase` quoted for an FTS5 query, so nothing in it is query syntax. */
export function fullTextPhrase(phrase: string): string {
	return `"${phrase.replaceAll('"', '""')}"`;
}

/**
 * The words of `text` as full-text search reads them, split at whatever is
 * not a letter, digit or mark: "50%_OFF" is "50" and "OFF", each of which a
 * message must hold, anywhere in it.
 */
export function wordsOf(text: string): string[] {
	return text.split(/[^\p{L}\p{N}\p{M}\p{Co}]+/u).filter((word) => word !== "");
}

/**
 * SQL for "`text` holds every one of `terms`", ignoring ASCII case; none when
 * there are no terms. They are sent as one parameter, however many there are.
 */
export function holdsEvery(text: SQLWrapper, terms: readonly string[]): SQL<boolean> | undefined {
	if (terms.length === 0) return undefined;
	const patterns = JSON.stringify(terms.map((term) => `%${escapeLike(term)}%`));
	return sql<boolean>`not exists (
		select 1 from json_each(${patterns}) as pattern
		where ${outerColumn(text)} not like pattern.value escape '\\'
	)`;
}

/**
 * The order SQLite stored messages in, which is the order they were written:
 * of two written in the same millisecond, the later is stored after.
 */
export const messageRowId = sql<number>`${message}.rowid`;

function matchInChat(db: Executor, match: ReturnType<typeof wordMatch>) {
	if (!match.fileName) return match.text;
	const named = db
		.select({ id: chatFile.id })
		.from(chatFile)
		.where(and(eq(chatFile.messageId, message.id), match.fileName));
	return or(match.text, exists(named));
}

function matchAcrossChats(
	db: Executor,
	match: ReturnType<typeof wordMatch>,
	eligibleMessage: SQL | undefined,
) {
	const text = db.select({ id: message.id }).from(message).where(and(eligibleMessage, match.text));
	const named = db
		.select({ id: message.id })
		.from(message)
		.innerJoin(chatFile, eq(chatFile.messageId, message.id))
		.where(and(eligibleMessage, match.fileName));
	return text.union(named);
}

/** A shorter substring alone can occur in too many messages to search across chats. */
const MIN_CROSS_CHAT_SUBSTRING_CHARACTERS = 3;

/** A character `highlight` puts before each occurrence, to count them: one no message is expected to hold. */
const OCCURRENCE_MARK = "\uE000";

/**
 * The words searched for, each as written. Quotes only group words, and
 * whatever holds the words they group holds each of them, so they are dropped.
 */
export function searchTerms(words: string): string[] {
	return words
		.replaceAll('"', " ")
		.split(/\s+/)
		.filter((term) => term !== "");
}
