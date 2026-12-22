import type { ResourceHidden } from "@sugabots/contracts/errors/proofs";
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
import { type Database, type Executor, type QueryFailure, query } from "../../database/database.ts";
import {
	bot,
	chatCompaction,
	chatFile,
	type MessageRow,
	message,
	placedChat,
	user,
} from "../../database/schema.ts";
import { among, escapeLike, outerColumn } from "../../database/sql.ts";
import type { Approved } from "../../proofs/approved.ts";
import type { ReachSet } from "../../proofs/reach-set.ts";
import type { ReachesChat } from "../../proofs/reaches-chat.ts";
import type { ServerSettings } from "../../server-settings/server-settings.ts";
import { sourceLinks } from "../assistant/source-links.ts";
import { loadFileParts } from "../store/file-parts.ts";
import { describeAttachment, formatHistoryTime } from "../store/message-text.ts";
import { type ParticipantRow, participantColumns, toMessage } from "../store/participants.ts";
import { recordTurnSources } from "../turns/turns.ts";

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
): Effect.fn.Return<HistorySearchResult, ResourceHidden, Database | ServerSettings.Service> {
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
	const match = words ? wordMatch(words, scope.kind) : undefined;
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
		scope.kind === "all" && match
			? yield* query((db) => db.select({ id: placedChat.id }).from(placedChat).where(eligibleChat))
			: undefined;
	if (reachedChats?.length === 0) return { messages: [], more: false };
	const inReachedChat = reachedChats
		? among(
				message.chatId,
				reachedChats.map(({ id }) => id),
			)
		: undefined;
	const matching =
		match &&
		(yield* query((db) =>
			messageMatching(
				db,
				match,
				scope.kind === "all" ? inReachedChat : eq(message.chatId, scope.reach.chat.value),
			),
		));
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
			.leftJoin(user, eq(user.id, message.authorMemberId))
			.leftJoin(bot, eq(bot.id, message.authorBotId))
			.$dynamic();
		const matchingMessage =
			match &&
			matching &&
			(inReachedChat && match.fileName
				? inArray(message.id, matchAcrossChats(db, match, matching.text, eligibleMessage))
				: matchInChat(db, match, matching.text));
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
	yield* recordTurnSources(principal, {
		access: approved.directAccess,
		chats: returned.map(({ message }) => message.chatId),
	});
	const links = yield* sourceLinks(approved.directAccess);
	return {
		messages: returned.map(({ message: row, ...author }) => {
			const usesComputer = current?.usesComputer === true && row.chatId === turnBot?.chat;
			const match = toHistoryMatch(
				row,
				author,
				(files.get(row.id) ?? []).map((file) => describeAttachment(file, { usesComputer })),
			);
			return {
				...match,
				...(scope.kind === "all" && { chatId: row.chatId }),
				...(links && { link: links.chat(row.chatId, row.id) }),
			};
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
 * Which messages match `words`. Each word is looked for as written (see
 * `searchTerms`): nothing is search syntax, so `OR` and a leading `-` are
 * words like any other. Two ways, either of which will do:
 *
 * - Full-text, stemmed and without stop words, so "hotels" finds "hotel" and a
 *   word English rules would drop (German "was") still matches as written.
 * - Every word as a substring, including words inside unsegmented text.
 *   Across chats, at least one word must be long enough for a substring search.
 *
 * Each is looked up in its own full-text index of `message.content`
 * (`message_search` and `message_search_trigram`), which hold every complete
 * message. `messageMatching` says how a search reads them, and how it puts
 * the best first. The workspace search matches messages the same way.
 */
export function wordMatch(words: string, scope: "chat" | "all") {
	const terms = searchTerms(words);
	const longTerms = terms.filter((term) => term.length >= MIN_CROSS_CHAT_SUBSTRING_CHARACTERS);
	const shortTerms = terms.filter((term) => term.length < MIN_CROSS_CHAT_SUBSTRING_CHARACTERS);
	const fullTextWords = terms.flatMap(wordsOf);
	return {
		scope,
		shortTerms,
		longTerms,
		/** The words a full-text match needs, each of which `fullTextQuery` makes one phrase. */
		fullTextWords,
		/** The `message_search` query for the words; none when no word is left. */
		wordsQuery: fullTextQuery(fullTextWords),
		/** The `message_search_trigram` query, which finds substrings of three characters or more, ignoring case. */
		substringsQuery: fullTextQuery(longTerms),
		fileName: holdsEvery(chatFile.name, terms),
	};
}

export type WordMatch = ReturnType<typeof wordMatch>;

/** How a search reads which of the messages it searches match its words. */
export interface MessageMatching {
	/** SQL for "the message matches": as words, or as substrings, and holds every short word. */
	readonly text: SQL<boolean>;
	/** SQL for "the message matches as words", which puts it before substring-only matches. */
	readonly fullText: SQL<boolean>;
	/**
	 * SQL for how often the words occur in a message, however long it is, for
	 * one that matches as words; 0 for any other. BM25 would put short messages
	 * first, and equal matches are meant to fall back to the newest. Each row
	 * it is read for costs a full-text lookup, so read it for few.
	 */
	readonly rank: SQL<number>;
	/**
	 * What to order by first, best first: matches as words, the most
	 * occurrences first. It reads the rank only of matches as words.
	 */
	readonly best: readonly SQL[];
}

/**
 * How to read which of the messages `searched` selects match `match`, the
 * cheaper way for them: look each of them up in the indexes, or read what
 * the indexes match and keep those among them. A lookup costs over ten times
 * reading a match, but the indexes also cover chats outside the search, so their
 * matches are read only when there are at most `INDEX_MATCHES_PER_MESSAGE`
 * for each message searched. Either way, what matches is the same.
 */
export const messageMatching = (
	db: Executor,
	match: WordMatch,
	searched: SQL | undefined,
): Effect.Effect<MessageMatching, QueryFailure> =>
	Effect.map(readsIndexMatches(db, match, searched), (fromIndex) =>
		fromIndex ? matchingFromIndexes(match) : matchingEachMessage(match),
	);

/**
 * Whether the indexes match few enough messages for `searched` to read them
 * all (see `messageMatching`). The matches are counted first, so the messages
 * searched are counted only as far as they need to be: one, for a rare word.
 */
const readsIndexMatches = (db: Executor, match: WordMatch, searched: SQL | undefined) =>
	Effect.gen(function* () {
		const queries = [
			...(match.wordsQuery ? [{ index: "message_search", query: match.wordsQuery }] : []),
			...(match.substringsQuery
				? [{ index: "message_search_trigram", query: match.substringsQuery }]
				: []),
		] as const;
		if (queries.length === 0) return false;
		let matches = 0;
		for (const { index, query: matchQuery } of queries) {
			const [counted] = yield* db.all<{ matches: number }>(
				sql`select count(*) as matches from (
					select 1 from ${sql.identifier(index)}
					where ${sql.identifier(index)} match ${matchQuery}
					limit ${INDEX_MATCHES_READ - matches + 1}
				)`,
			);
			matches += counted?.matches ?? 0;
			if (matches > INDEX_MATCHES_READ) return false;
		}
		if (matches === 0) return true;
		const messagesNeeded = Math.ceil(matches / INDEX_MATCHES_PER_MESSAGE);
		const [searchedCount] = yield* db.all<{ messages: number }>(
			sql`select count(*) as messages from (
				select 1 from ${message} where ${searched ?? sql`1`} limit ${messagesNeeded}
			)`,
		);
		return (searchedCount?.messages ?? 0) >= messagesNeeded;
	});

/** Each message searched looked up in the indexes, by its own row of each. */
function matchingEachMessage(match: WordMatch): MessageMatching {
	const fullText = (
		match.wordsQuery ? indexedMatch("message_search", match.wordsQuery) : sql<boolean>`0`
	).mapWith(Boolean);
	const longWords = match.substringsQuery
		? indexedMatch("message_search_trigram", match.substringsQuery)
		: undefined;
	// Words first: SQLite stops at the first that holds, and a trigram lookup costs more.
	return withRank(match, fullText, and(shortWordsIn(match), or(fullText, longWords)));
}

/** What each index matches read once, and the messages searched kept by being among them. */
function matchingFromIndexes(match: WordMatch): MessageMatching {
	const indexed = (rowIds: SQL) =>
		sql<boolean>`${message.id} in (
			select message_search_row.message_id from message_search_row
			where message_search_row.rowid in (${rowIds})
		)`;
	const matchedBy = (
		fullTextIndex: "message_search" | "message_search_trigram",
		matchQuery: string,
	) =>
		sql`select rowid from ${sql.identifier(fullTextIndex)} where ${sql.identifier(fullTextIndex)} match ${matchQuery}`;
	const words = match.wordsQuery ? matchedBy("message_search", match.wordsQuery) : undefined;
	const substrings = match.substringsQuery
		? matchedBy("message_search_trigram", match.substringsQuery)
		: undefined;
	const fullText = (words ? indexed(words) : sql<boolean>`0`).mapWith(Boolean);
	// One `in` set for both indexes, which measured twice as fast as a set for each.
	const either =
		words && substrings
			? indexed(sql`${words} union all ${substrings}`)
			: words || substrings
				? indexed((words ?? substrings) as SQL)
				: sql<boolean>`0`;
	return withRank(match, fullText, and(shortWordsIn(match), either));
}

/**
 * `matching` with the rank of a full-text match. A chat's search may find
 * messages by short words alone (see `shortWordsIn`), without the indexes.
 */
function withRank(
	match: WordMatch,
	fullText: SQL<boolean>,
	matching: SQL | undefined,
): MessageMatching {
	const shortWords = shortWordsIn(match);
	const text = (
		match.scope === "chat" && !match.substringsQuery && shortWords ? shortWords : matching
	) as SQL<boolean>;
	const occurrences = sql`length(highlight(message_search, 0, ${OCCURRENCE_MARK}, ''))
		- length(message_search.content)`;
	const rank = match.wordsQuery
		? sql<number>`coalesce(${fromMessageIndex("message_search", match.wordsQuery, occurrences)}, 0)`.mapWith(
				Number,
			)
		: sql<number>`0`.mapWith(Number);
	return {
		text,
		fullText,
		rank,
		best: [desc(fullText), desc(sql`case when ${fullText} then ${rank} else 0 end`)],
	};
}

/** SQL for "the message holds every short word", which may be part of a longer one; none without short words. */
function shortWordsIn(match: WordMatch) {
	return holdsEvery(message.content, match.shortTerms);
}

/**
 * The most index matches `messageMatching` reads: past them, a search looks
 * up each message it searches, which costs too much only when it searches
 * many, and the time limit decides.
 */
const INDEX_MATCHES_READ = 1_000_000;

/**
 * How many index matches `messageMatching` reads, at most, for each message
 * searched, rather than look each up: a lookup measured over ten times the
 * cost, and the margin covers matches of other chats costing more to keep out.
 */
const INDEX_MATCHES_PER_MESSAGE = 4;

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

function matchInChat(db: Executor, match: WordMatch, text: SQL<boolean>) {
	if (!match.fileName) return text;
	const named = db
		.select({ id: chatFile.id })
		.from(chatFile)
		.where(and(eq(chatFile.messageId, message.id), match.fileName));
	return or(text, exists(named));
}

function matchAcrossChats(
	db: Executor,
	match: WordMatch,
	text: SQL<boolean>,
	eligibleMessage: SQL | undefined,
) {
	const saying = db.select({ id: message.id }).from(message).where(and(eligibleMessage, text));
	const named = db
		.select({ id: message.id })
		.from(message)
		.innerJoin(chatFile, eq(chatFile.messageId, message.id))
		.where(and(eligibleMessage, match.fileName));
	return saying.union(named);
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
