export * as WorkspaceSearch from "./workspace-search.ts";

import { messageAuthorName } from "@sugabots/contracts";
import { SearchTookTooLong } from "@sugabots/contracts/errors/workspace";
import {
	EARLIER_RUNS_COUNTED,
	MATCHES_COUNTED,
	type WorkspaceSearchResults,
} from "@sugabots/contracts/workspace-search";
import {
	and,
	desc,
	eq,
	isNotNull,
	isNull,
	not,
	or,
	type SQL,
	type SQLWrapper,
	sql,
} from "drizzle-orm";
import { Context, DateTime, Duration, Effect, Layer, Semaphore } from "effect";
import {
	type Executor,
	type QueryFailure,
	queryCatching,
	serviceOperations,
} from "../../database/database.ts";
import { isCanceledStatement } from "../../database/errors.ts";
import {
	automation,
	automationFeed,
	automationRun,
	bot,
	type ChatFileRow,
	chat,
	chatCompaction,
	chatFile,
	chatParticipant,
	file,
	member,
	message,
	project,
	projectChat,
} from "../../database/schema.ts";
import { among, escapeLike, outerColumn } from "../../database/sql.ts";
import type { Principal } from "../../principal.ts";
import type { ReachSet } from "../../proofs/reach-set.ts";
import { processLayer, Tier } from "../../tiers.ts";
import { TRIGGER_DATA_HEADING } from "../automations/automation.ts";
import { participantColumns, toParticipant } from "../store/participants.ts";
import { outsideTurnPrompt, searchTerms, wordMatch } from "./search-history.ts";

/**
 * Finds what a member reaches across a workspace, for an operation that
 * proved what its reader reaches.
 */
export interface Interface {
	/**
	 * What `reach` reaches that `words` find, as many of each kind as `size`
	 * gives, best first: chats, automations and files whose names hold every
	 * word, a chat's participants' names counting as its own; and messages that
	 * say them, an automation's runs found once, from the newest run that
	 * matched. A turn finds none of its own chat's messages its prompt holds.
	 * Fails when the search runs past its time limit.
	 */
	readonly search: <P, W>(
		reach: ReachSet<P, W>,
		words: string,
		size: Size,
	) => Effect.Effect<WorkspaceSearchResults, SearchTookTooLong>;
}

export class Service extends Context.Service<Service, Interface>()(
	"@sugabots/core/WorkspaceSearch",
) {
	declare readonly [Tier]: "process";
}

export const make = Effect.gen(function* () {
	const operation = yield* serviceOperations<Interface>("WorkspaceSearch");
	const searching = yield* Semaphore.make(SEARCHES_AT_ONCE);
	return Service.of({
		search: (reach, words, size) =>
			operation(
				"search",
				searching
					.withPermits(1)(
						queryCatching(
							(db) => withSearchSettings(db, searchIn(db, reach, words.trim(), size)),
							(failure) => (isCanceledStatement(failure) ? new SearchTookTooLong() : undefined),
						),
					)
					.pipe(
						Effect.tap(({ read }) =>
							Effect.annotateCurrentSpan({
								"search.projects": read.projects,
								"search.chats": read.chats,
								"search.messages": read.messages,
							}),
						),
						Effect.map(({ found }) => found),
						// From when it was asked, its wait for a turn included: stopping it
						// takes it out of the queue, or stops the statement it is on.
						Effect.timeoutOrElse({
							duration: Duration.millis(TIME_LIMIT_MS),
							orElse: () => Effect.fail(new SearchTookTooLong()),
						}),
						Effect.tapError(() => Effect.annotateCurrentSpan("search.timed_out", true)),
					),
			),
	});
});

export const layerNoDeps = processLayer(Layer.effect(Service, make));

export const layer = layerNoDeps;

/**
 * The most searches the server runs at once. More wait their turn, so a burst
 * of them leaves the rest of the database pool, ten by default, to the work
 * members wait on, such as sending messages.
 */
const SEARCHES_AT_ONCE = 3;

/** How long a search may take before it gives up. */
const TIME_LIMIT_MS = 3_000;

/** How much a search returns of each kind, of each chat's matches, and of each message around its match. */
export interface Size {
	readonly perKind: number;
	readonly perChat: number;
	readonly excerptCharacters: number;
}

/** What a member's search box has room for. */
export const forMembers: Size = { perKind: 20, perChat: 10, excerptCharacters: 160 };

/** What a bot's turn gets: fewer and shorter results, as each costs it tokens. */
export const forTurns: Size = { perKind: 5, perChat: 1, excerptCharacters: 100 };

/**
 * The most matching messages a search ranks, newest first: a common word can
 * be in more of a member's own messages than can be ranked in time.
 */
const MESSAGE_CANDIDATES = 2_000;

/** How much of an excerpt precedes its match, at most. */
const EXCERPT_LEAD = 40;

const NOTHING_FOUND: Readonly<WorkspaceSearchResults> = {
	chats: [],
	messages: [],
	automations: [],
	files: [],
};

/**
 * `work`, under a search's settings, put back after for a caller's
 * transaction, which would otherwise keep them:
 *
 * - Postgres holds each statement to the time limit too, so a statement stops
 *   though the search stopping never reaches it; or to a shorter limit a
 *   caller's transaction set.
 * - Each statement is planned for the values it is given. A prepared
 *   statement run five times in one database session may otherwise be planned
 *   once without them, for good: not knowing how rare the words are, nor which
 *   chats, that plan reads every message, run and project there is rather than
 *   the matches the indexes find.
 */
const withSearchSettings = <A>(db: Executor, work: Effect.Effect<A, QueryFailure>) =>
	Effect.gen(function* () {
		const [callers] = yield* db.execute<{ ms: string; planning: string }>(
			sql`select (select setting from pg_settings where name = 'statement_timeout') as ms,
				current_setting('plan_cache_mode') as planning`,
			"objects",
		);
		const callersMs = Number(callers?.ms ?? 0);
		yield* setSearchSettings(db, {
			timeoutMs: callersMs > 0 ? Math.min(callersMs, TIME_LIMIT_MS) : TIME_LIMIT_MS,
			planning: "force_custom_plan",
		});
		const done = yield* work;
		yield* setSearchSettings(db, { timeoutMs: callersMs, planning: callers?.planning ?? "auto" });
		return done;
	});

/**
 * Sets the open transaction's `statement_timeout`, in milliseconds (none at
 * 0), and its `plan_cache_mode`.
 */
const setSearchSettings = (db: Executor, settings: { timeoutMs: number; planning: string }) =>
	db.execute(
		sql`select set_config('statement_timeout', ${`${settings.timeoutMs}ms`}, true),
			set_config('plan_cache_mode', ${settings.planning}, true)`,
		"objects",
	);

/** How much a search read, which its span records, never what it looked for. */
interface Read {
	readonly projects: number;
	readonly chats: number;
	readonly messages: number;
}

/** The search, its statements run on `db`, and how much it read. */
const searchIn = <P, W>(db: Executor, reach: ReachSet<P, W>, words: string, size: Size) =>
	Effect.gen(function* () {
		const nothing = { found: NOTHING_FOUND, read: { projects: 0, chats: 0, messages: 0 } };
		const names = nameMatch(words);
		if (!names) return nothing;
		const projectIds = yield* reachedProjects(db, reach);
		if (projectIds.length === 0) return nothing;
		const listing = yield* chatsIn(db, projectIds);
		const prompt = yield* turnPromptOf(db, reach.principal.value);
		const chats = yield* foundChats(db, projectIds, names, size);
		const match = wordMatch(words, "all");
		// Short words alone, as typed on the way to a longer one, are in too many messages to rank.
		const messages =
			match.longTerms.length > 0
				? yield* foundMessages(
						db,
						listing,
						match,
						prompt && outsideTurnPrompt(message, prompt.chatId, prompt.keptFrom),
						size,
					)
				: { found: [], read: 0 };
		const automations = yield* foundAutomations(db, projectIds, names, size);
		const files = yield* foundFiles(
			db,
			projectIds,
			listing,
			names,
			prompt && {
				// One whose chat is gone was made in no chat a turn is in.
				written: or(
					isNull(file.createdInChatId),
					outsideTurnPrompt(
						{ chatId: file.createdInChatId, createdAt: file.createdAt },
						prompt.chatId,
						prompt.keptFrom,
					),
				),
				sent: outsideTurnPrompt(
					{ chatId: chatFile.chatId, createdAt: sentAt },
					prompt.chatId,
					prompt.keptFrom,
				),
			},
			size,
		);
		const read: Read = {
			projects: projectIds.length,
			chats: listing.length,
			messages: messages.read,
		};
		return {
			found: {
				chats: chats.map((found) => ({
					...found,
					resolvedAt: found.resolvedAt?.toISOString() ?? null,
				})),
				messages: messages.found,
				automations,
				files,
			},
			read,
		};
	});

/**
 * For a turn, its own chat and where that chat's history in its prompt
 * begins, so its search leaves out the messages and files its prompt holds
 * (see `outsideTurnPrompt`); nothing for a member, whose search finds all.
 */
const turnPromptOf = (db: Executor, principal: Principal) =>
	Effect.gen(function* () {
		if (principal._tag !== "BotForAsker" && principal._tag !== "AutomationRun") return undefined;
		const [compaction] = yield* db
			.select({ keptFrom: chatCompaction.keptFrom })
			.from(chatCompaction)
			.where(eq(chatCompaction.chatId, principal.chat));
		return { chatId: principal.chat, keptFrom: compaction?.keptFrom ?? null };
	});

/**
 * When a file sent on a message came into its chat: when the message was,
 * which can be long after the file was uploaded.
 */
const sentAt = sql`(
	select carrying.created_at from ${message} as carrying
	where carrying.id = ${outerColumn(chatFile.messageId)}
)`;

/** How a search matches a name, and puts the best first. */
interface NameMatch {
	/** SQL for "`text` holds every word searched for". */
	readonly holds: (text: SQLWrapper) => SQL<boolean>;
	/** SQL to order by, ascending: the name starts with the words, holds them, or neither. */
	readonly rank: (name: SQLWrapper) => SQL<number>;
}

/** How to match `words` in names; none when no word is left. */
function nameMatch(words: string): NameMatch | undefined {
	const terms = searchTerms(words);
	if (terms.length === 0) return undefined;
	const patterns = terms.map((term) => `%${escapeLike(term)}%`);
	const prefix = `${escapeLike(terms.join(" "))}%`;
	const holds = (text: SQLWrapper) =>
		sql<boolean>`${text} ilike all(${sql.param(patterns)}::text[])`;
	return {
		holds,
		rank: (name) =>
			sql<number>`case when ${name} ilike ${prefix} then 0 when ${holds(name)} then 1 else 2 end`,
	};
}

/**
 * The projects of the workspace `reach` reaches, read first so each kind is
 * read from them rather than from every match in the database. No index on
 * projects covers both kinds, so each is read by its own: the projects members
 * made by their addresses, and bots' default projects through the bots.
 */
const reachedProjects = <P, W>(db: Executor, reach: ReachSet<P, W>) => {
	const workspaceId = reach.workspace.value;
	const madeByMembers = db
		.select({ id: project.id })
		.from(project)
		.where(
			and(
				eq(project.workspaceId, workspaceId),
				isNull(project.defaultOfBotId),
				reach.reachesProject(project.id),
			),
		);
	const botsDefaults = db
		.select({ id: project.id })
		.from(bot)
		.innerJoin(project, eq(project.defaultOfBotId, bot.id))
		.where(and(eq(bot.workspaceId, workspaceId), reach.reachesProject(project.id)));
	return Effect.map(madeByMembers.unionAll(botsDefaults), (rows) => rows.map(({ id }) => id));
};

/** One of the chats of the reached projects, as a search reads from it. */
interface ListedChat {
	readonly chatId: string;
	readonly projectId: string;
	/** On an automation's feed or run: the automation. */
	readonly automationId: string | null;
	/** On a run: its automation's feed, which it opens in; null while there is none. */
	readonly feedId: string | null;
	/** Whether it is a run's own chat, which serves no file sent in it. */
	readonly inRun: boolean;
}

/**
 * The chats of the reached projects: their chats, and their automations'
 * feeds and runs, deleted automations' included, as they keep what was said
 * and made in them. The ids are read first and sent with each kind's query,
 * as the history search sends the chats it searches, so Postgres reads only
 * these chats' messages and files, by their indexes.
 */
const chatsIn = (db: Executor, projectIds: readonly string[]) =>
	Effect.gen(function* () {
		const automations = yield* db
			.select({ id: automation.id, projectId: automation.projectId })
			.from(automation)
			.where(among(automation.projectId, projectIds));
		const automationIds = automations.map(({ id }) => id);
		const projectOf = new Map(automations.map(({ id, projectId }) => [id, projectId]));
		const chats = yield* db
			.select({ chatId: projectChat.chatId, projectId: projectChat.projectId })
			.from(projectChat)
			.where(among(projectChat.projectId, projectIds));
		const feeds = yield* db
			.select({ chatId: automationFeed.chatId, automationId: automationFeed.automationId })
			.from(automationFeed)
			.where(among(automationFeed.automationId, automationIds));
		const runs = yield* db
			.select({ chatId: automationRun.chatId, automationId: automationRun.automationId })
			.from(automationRun)
			.where(among(automationRun.automationId, automationIds));
		const feedOf = new Map(feeds.map(({ chatId, automationId }) => [automationId, chatId]));
		const ofAutomation = ({ chatId, automationId }: { chatId: string; automationId: string }) => ({
			chatId,
			projectId: projectOf.get(automationId) ?? "",
			automationId,
			feedId: feedOf.get(automationId) ?? null,
		});
		return [
			...chats.map(
				(listed): ListedChat => ({ ...listed, automationId: null, feedId: null, inRun: false }),
			),
			...feeds.map((feed): ListedChat => ({ ...ofAutomation(feed), inRun: false })),
			...runs.map((run): ListedChat => ({ ...ofAutomation(run), inRun: true })),
		];
	});

/**
 * What a chat is found by: its title, and the names of the members and bots
 * who have taken part in it. Each kind of participant is read on its own, so
 * each is found by its index.
 */
const chatSearchText = sql`concat_ws(' ', ${chat.title},
	(
		select string_agg(participating_member.name, ' ')
		from ${chatParticipant} as member_participant
		inner join ${member} as participating_member on participating_member.id = member_participant.member_id
		where member_participant.chat_id = ${outerColumn(chat.id)} and member_participant.member_id is not null
	),
	(
		select string_agg(participating_bot.name, ' ')
		from ${chatParticipant} as bot_participant
		inner join ${bot} as participating_bot on participating_bot.id = bot_participant.bot_id
		where bot_participant.chat_id = ${outerColumn(chat.id)} and bot_participant.bot_id is not null
	)
)`;

/** The chats of the reached projects, resolved ones among them, found by `chatSearchText`. */
const foundChats = (db: Executor, projectIds: readonly string[], match: NameMatch, size: Size) =>
	db
		.select({
			id: chat.id,
			projectId: projectChat.projectId,
			title: chat.title,
			resolvedAt: projectChat.resolvedAt,
		})
		.from(projectChat)
		.innerJoin(chat, eq(chat.id, projectChat.chatId))
		.where(and(among(projectChat.projectId, projectIds), match.holds(chatSearchText)))
		.orderBy(match.rank(chat.title), desc(chat.updatedAt), desc(chat.id))
		.limit(size.perKind);

/** The reached projects' automations that are still there, found by name. */
const foundAutomations = (
	db: Executor,
	projectIds: readonly string[],
	match: NameMatch,
	size: Size,
) =>
	db
		.select({ id: automation.id, projectId: automation.projectId, name: automation.name })
		.from(automation)
		.where(
			and(
				among(automation.projectId, projectIds),
				isNull(automation.deletedAt),
				match.holds(automation.name),
			),
		)
		.orderBy(match.rank(automation.name), desc(automation.updatedAt), desc(automation.id))
		.limit(size.perKind);

/**
 * The files the reached projects' Files list, found by name, as
 * `Files.listInProject` lists them: those bots wrote, which are their
 * projects', and those sent on messages in their chats and automations'
 * feeds, as no chat serves a file sent in a run. The best named come first.
 */
const foundFiles = (
	db: Executor,
	projectIds: readonly string[],
	listing: readonly ListedChat[],
	match: NameMatch,
	searchable: { written?: SQL; sent?: SQL } | undefined,
	size: Size,
) =>
	Effect.gen(function* () {
		const projectOf = new Map(listing.map(({ chatId, projectId }) => [chatId, projectId]));
		const serving = listing.flatMap(({ chatId, inRun }) => (inRun ? [] : [chatId]));
		const written = yield* writtenFilesNamed(
			db,
			projectIds,
			match,
			size.perKind,
			searchable?.written,
		);
		const sent = yield* messageFilesNamed(db, serving, match, size.perKind, searchable?.sent);
		return [
			...written.map(({ rank, updatedAt, ...found }) => ({ rank, updatedAt, found })),
			...sent.map(({ rank, updatedAt, ...row }) => ({
				rank,
				updatedAt,
				found: toFoundMessageFile(row, projectOf),
			})),
		]
			.sort(bestNamedFirst)
			.slice(0, size.perKind)
			.map(({ found }) => found);
	});

/** The files bots wrote in the reached projects, by title. */
const writtenFilesNamed = (
	db: Executor,
	projectIds: readonly string[],
	match: NameMatch,
	limit: number,
	searchable?: SQL,
) =>
	db
		.select({
			id: file.id,
			projectId: file.projectId,
			kind: file.kind,
			name: file.title,
			rank: match.rank(file.title),
			updatedAt: file.updatedAt,
		})
		.from(file)
		.where(and(among(file.projectId, projectIds), match.holds(file.title), searchable))
		.orderBy(match.rank(file.title), desc(file.updatedAt), desc(file.id))
		.limit(limit);

/** The files sent on messages in `chatIds`, by the name they were sent with. */
const messageFilesNamed = (
	db: Executor,
	chatIds: readonly string[],
	match: NameMatch,
	limit: number,
	searchable?: SQL,
) =>
	db
		.select({
			id: chatFile.id,
			chatId: chatFile.chatId,
			kind: chatFile.kind,
			name: chatFile.name,
			rank: match.rank(chatFile.name),
			updatedAt: chatFile.updatedAt,
		})
		.from(chatFile)
		.where(
			and(
				among(chatFile.chatId, chatIds),
				isNotNull(chatFile.messageId),
				match.holds(chatFile.name),
				searchable,
			),
		)
		.orderBy(match.rank(chatFile.name), desc(chatFile.updatedAt), desc(chatFile.id))
		.limit(limit);

type FoundFile = WorkspaceSearchResults["files"][number];

/** A found file to put among others: how well its name matched, and when it last changed. */
interface RankedFile {
	rank: number;
	updatedAt: Date;
	found: FoundFile;
}

/** Best named first, then the newest changed, then by id, as each query orders its own. */
function bestNamedFirst(a: RankedFile, b: RankedFile): number {
	return (
		a.rank - b.rank ||
		b.updatedAt.getTime() - a.updatedAt.getTime() ||
		(a.found.id < b.found.id ? 1 : a.found.id > b.found.id ? -1 : 0)
	);
}

/** A file sent on a message as the API describes it, in the project whose Files list it. */
function toFoundMessageFile(
	row: Pick<ChatFileRow, "id" | "chatId" | "kind" | "name">,
	projectOf: ReadonlyMap<string, string>,
): FoundFile {
	const projectId = row.chatId && projectOf.get(row.chatId);
	if (!row.chatId || !projectId) {
		throw new Error(`File ${row.id} is not one a project's Files list`);
	}
	return { ...row, chatId: row.chatId, projectId };
}

type MessageMatch = ReturnType<typeof wordMatch>;
type FoundMessage = WorkspaceSearchResults["messages"][number];

/**
 * The messages in `listing` that say what was searched for, best first, and
 * how many were read. What was said in chats and what runs said are read
 * apart, so an automation that runs often can't crowd out what members said.
 * A chat is found once, placed by its best match and with its newest matches,
 * so a busy one can't crowd out the rest; an automation's runs are found once,
 * from the newest that matched.
 */
const foundMessages = (
	db: Executor,
	listing: readonly ListedChat[],
	match: MessageMatch,
	searchable: SQL | undefined,
	size: Size,
) =>
	Effect.gen(function* () {
		const said = yield* chatMessageCandidates(db, listing, match, searchable);
		const ran = yield* runMatches(db, listing, match, searchable);
		const projectOf = new Map(listing.map(({ chatId, projectId }) => [chatId, projectId]));
		const feedOf = new Map(
			listing.flatMap(({ chatId, automationId, inRun }) =>
				automationId !== null && !inRun ? [[automationId, chatId] as const] : [],
			),
		);
		// Reading as many as a search ranks may leave a chat's older matches unread.
		const readAll = said.length < MESSAGE_CANDIDATES;
		const chosen = [
			...[...Map.groupBy(said, ({ chatId }) => chatId)].flatMap(
				([chatId, candidates]): Chosen[] => {
					const [best] = candidates.toSorted(byBestMatch);
					const projectId = projectOf.get(chatId);
					if (!best || !projectId) return [];
					return [
						{
							kind: "chat",
							candidate: best,
							shown: candidates.sort(byNewest).slice(0, size.perChat),
							matches: candidates.length,
							chatId,
							projectId,
						},
					];
				},
			),
			...ran.flatMap((candidate): Chosen[] => {
				const feedId = feedOf.get(candidate.automationId);
				if (feedId === undefined) return [];
				const projectId = projectOf.get(feedId);
				return projectId ? [{ kind: "run", candidate, feedId, projectId }] : [];
			}),
		]
			.sort((one, other) => byBestMatch(one.candidate, other.candidate))
			.slice(0, size.perKind);
		const read = said.length + (ran[0]?.matches ?? 0);
		if (chosen.length === 0) return { found: [], read };
		const shown = yield* messagesShown(
			db,
			chosen.flatMap((entry) =>
				entry.kind === "chat" ? entry.shown.map(({ id }) => id) : [entry.candidate.id],
			),
			match.longTerms,
			size.excerptCharacters,
		);
		const automationNames = yield* automationNamesOf(
			db,
			chosen.flatMap((entry) => (entry.kind === "run" ? [entry.candidate.automationId] : [])),
		);
		const found = chosen.flatMap((entry): FoundMessage[] => {
			if (entry.kind === "chat") {
				const [first, ...rest] = entry.shown.flatMap((candidate) => {
					const row = shown.get(candidate.id);
					return row ? [{ candidate, row }] : [];
				});
				if (!first) return [];
				return [
					{
						kind: "chat",
						projectId: entry.projectId,
						chatId: entry.chatId,
						// From a match it shows: its best match may not be one, and isn't read.
						chatTitle: first.row.chatTitle,
						matches: [
							shownMatch(first.candidate, first.row),
							...rest.map(({ candidate, row }) => shownMatch(candidate, row)),
						],
						matchCount: Math.min(entry.matches, MATCHES_COUNTED),
						moreMatches: entry.matches > MATCHES_COUNTED || !readAll,
					},
				];
			}
			const row = shown.get(entry.candidate.id);
			if (!row) return [];
			const { automationId, runChatId, earlierRuns } = entry.candidate;
			return [
				{
					kind: "run",
					...shownMatch(entry.candidate, row),
					projectId: entry.projectId,
					chatId: entry.feedId,
					automationId,
					automationName: automationNames.get(automationId) ?? row.chatTitle,
					runChatId,
					earlierRuns: Math.min(earlierRuns, EARLIER_RUNS_COUNTED),
					moreEarlierRuns: earlierRuns > EARLIER_RUNS_COUNTED,
				},
			];
		});
		return { found, read };
	});

/** A message as a search shows it: who wrote it, when, and the words around its match. */
function shownMatch(
	candidate: Candidate,
	row: { readonly author: string; readonly excerpt: string },
) {
	return {
		id: candidate.id,
		author: row.author,
		at: candidate.createdAt.toISOString(),
		excerpt: row.excerpt,
	};
}

/** A message a search may show, and how well it matched. */
interface Candidate {
	readonly id: string;
	readonly createdAt: Date;
	/** When it was written, in microseconds, which orders it finer than `createdAt` can. */
	readonly createdMicros: bigint;
	/** Whether it matched as words, rather than only as part of one. */
	readonly fullText: boolean;
	readonly rank: number;
}

/** The best message of an automation's newest run that matched. */
interface RunMatch extends Candidate {
	readonly runChatId: string;
	readonly automationId: string;
	/** How many of the automation's earlier runs matched too. */
	readonly earlierRuns: number;
	/** How many messages of the reached automations' runs matched, all of which were read. */
	readonly matches: number;
}

/** What a search shows: a chat, with its best matches, or the message shown for an automation's runs. */
type Chosen =
	| {
			readonly kind: "chat";
			/** Its best match, which places it among the rest. */
			readonly candidate: Candidate;
			/** Its matches shown, newest first. */
			readonly shown: readonly Candidate[];
			/** How many of its messages matched, of those read. */
			readonly matches: number;
			readonly chatId: string;
			readonly projectId: string;
	  }
	| {
			readonly kind: "run";
			readonly candidate: RunMatch;
			readonly feedId: string;
			readonly projectId: string;
	  };

/**
 * SQL for "the message is the result of one of its feed's automation's runs,
 * posted there". Anywhere else, such as a project's chat an upgrade moved a
 * result to, it is a message like any other.
 */
const resultInItsFeed = sql<boolean>`exists (
	select 1
	from ${automationRun} as posting_run
	inner join ${automationFeed} as posting_feed on posting_feed.automation_id = posting_run.automation_id
	where posting_run.id = ${outerColumn(message.runId)} and posting_feed.chat_id = ${outerColumn(message.chatId)}
)`;

// The run keeps the instructions it accepted. The original trigger JSON follows the last
// heading even when the instructions quote that heading or an upgrade renames a trigger field.
const searchableMessageContent = sql<string>`case
	when ${message.automationTrigger} is not null and ${message.content} <> ${automationRun.instructions}
		and strpos(${message.content}, ${TRIGGER_DATA_HEADING}) > 0
	then ${automationRun.instructions} || E'\\n' || split_part(${message.content}, ${TRIGGER_DATA_HEADING}, -1)
	else ${message.content} end`;

/**
 * The newest finished matches in the reached chats and feeds. Run results
 * posted in their own feed are ranked with their run.
 */
const chatMessageCandidates = (
	db: Executor,
	listing: readonly ListedChat[],
	match: MessageMatch,
	searchable: SQL | undefined,
) => {
	const chats = listing.flatMap(({ chatId, automationId }) =>
		automationId === null ? [chatId] : [],
	);
	const feeds = listing.flatMap(({ chatId, automationId, inRun }) =>
		automationId !== null && !inRun ? [chatId] : [],
	);
	return db
		.select({
			id: message.id,
			chatId: message.chatId,
			createdAt: message.createdAt,
			createdMicros: microsecondsOf(message.createdAt),
			fullText: match.fullText,
			rank: match.rank.mapWith(Number),
		})
		.from(message)
		.where(
			and(
				or(among(message.chatId, chats), and(among(message.chatId, feeds), not(resultInItsFeed))),
				eq(message.status, "complete"),
				match.text,
				searchable,
			),
		)
		.orderBy(desc(message.createdAt), desc(message.id))
		.limit(MESSAGE_CANDIDATES);
};

/**
 * For each reached automation with a feed, the best message of its newest
 * run that said what was searched for, and how many of its earlier runs did
 * too: in the runs' chats, or their results posted to the feed. Runs are
 * newest by when they were accepted, as an automation lists them. Every
 * matching message is read and grouped here, so one automation's many
 * matches can't hide another's; the time limit bounds how many can be read.
 */
const runMatches = (
	db: Executor,
	listing: readonly ListedChat[],
	match: MessageMatch,
	searchable: SQL | undefined,
) => {
	const runChats = listing.flatMap(({ chatId, inRun, feedId }) =>
		inRun && feedId !== null ? [chatId] : [],
	);
	const feeds = listing.flatMap(({ chatId, automationId, inRun }) =>
		automationId !== null && !inRun ? [chatId] : [],
	);
	const runMessageMatch = match.inText(sql`run_message.content`);
	const fields = (
		score: Pick<MessageMatch, "fullText" | "rank">,
	) => sql`${message.id} as id, ${message.createdAt} as created_at,
		${microsecondsOf(message.createdAt)} as created_micros,
		${score.fullText} as full_text, ${score.rank} as rank, ${automationRun.id} as run_id,
		${automationRun.chatId} as run_chat_id, ${automationRun.automationId} as automation_id,
		${automationRun.acceptedAt} as accepted_at`;
	// The content indexes find candidates. A trigger that matches only on its delivery note
	// drops out in the second check, before it can affect a run's rank or count.
	const finishedMatch = sql`${message.status} = 'complete' and ${match.text ?? sql`false`}
		and ${searchable ?? sql`true`}`;
	return Effect.map(
		db.execute<RunMatchRow>(
			sql`
			with matched as (
				select ${fields(runMessageMatch)}
				from ${message}
				inner join ${automationRun} on ${automationRun.chatId} = ${message.chatId}
				cross join lateral (select ${searchableMessageContent} as content) as run_message
				where ${among(message.chatId, runChats)} and ${finishedMatch}
					and (${message.automationTrigger} is null or ${runMessageMatch.text ?? sql`false`})
				union all
				select ${fields(match)}
				from ${message}
				inner join ${automationRun} on ${automationRun.id} = ${message.runId}
				inner join ${automationFeed} on ${automationFeed.chatId} = ${message.chatId}
					and ${automationFeed.automationId} = ${automationRun.automationId}
				where ${among(message.chatId, feeds)} and ${finishedMatch}
			), in_order as (
				select matched.*,
					dense_rank() over (
						partition by automation_id order by accepted_at desc, run_id desc
					) as run_order,
					row_number() over (
						partition by run_id order by full_text desc, rank desc, created_at desc, id desc
					) as best_in_run,
					count(*) over () as matches
				from matched
			), counted as (
				select in_order.*, max(run_order) over (partition by automation_id) as runs
				from in_order
			)
			select id, created_at, created_micros, full_text, rank, run_chat_id, automation_id,
				runs - 1 as earlier_runs, matches
			from counted
			where run_order = 1 and best_in_run = 1
		`,
			"objects",
		),
		(rows) =>
			rows.map(
				(row): RunMatch => ({
					id: row.id,
					createdAt: DateTime.toDate(DateTime.makeUnsafe(row.created_at)),
					createdMicros: BigInt(row.created_micros),
					fullText: row.full_text,
					rank: Number(row.rank),
					runChatId: row.run_chat_id,
					automationId: row.automation_id,
					earlierRuns: Number(row.earlier_runs),
					matches: Number(row.matches),
				}),
			),
	);
};

/** A row `runMatches` reads, as the driver returns it. */
interface RunMatchRow {
	readonly id: string;
	readonly created_at: Date | string;
	readonly created_micros: string;
	readonly full_text: boolean;
	readonly rank: number | string;
	readonly run_chat_id: string;
	readonly automation_id: string;
	readonly earlier_runs: number | string;
	readonly matches: number | string;
}

/** Orders candidates best first: matched as words, then by rank, then as `byNewest` does. */
function byBestMatch(one: Candidate, other: Candidate): number {
	return (
		Number(other.fullText) - Number(one.fullText) || other.rank - one.rank || byNewest(one, other)
	);
}

/** Orders candidates newest first, then by id. */
function byNewest(one: Candidate, other: Candidate): number {
	return descending(one.createdMicros, other.createdMicros) || descending(one.id, other.id);
}

/** Orders `one` after `other` when it is smaller, before when larger. */
function descending<T extends bigint | string>(one: T, other: T): number {
	return one === other ? 0 : one < other ? 1 : -1;
}

/**
 * SQL for when `createdAt` was, in microseconds since 1970, as Postgres keeps
 * it: finer than a JavaScript date, so messages written in the same
 * millisecond still order by when each was.
 */
function microsecondsOf(createdAt: SQLWrapper) {
	return sql<string>`(extract(epoch from ${createdAt}) * 1000000)::bigint`.mapWith(BigInt);
}

/**
 * Who wrote the messages `ids`, the title of the chat each is in, and about
 * `characters` of each around the first of `terms` it holds as
 * written, or its start when it holds none, such as when it matched another
 * form of a word. The excerpt is cut in Postgres, so a long reply is never
 * read whole.
 */
const messagesShown = (
	db: Executor,
	ids: readonly string[],
	terms: readonly string[],
	characters: number,
) => {
	const firstTerm =
		terms.length === 0
			? sql<number | null>`null`
			: sql<number | null>`(
				select min(nullif(regexp_instr(${searchableMessageContent}, term, 1, 1, 0, 'iq'), 0))
				from unnest(${sql.param(terms)}::text[]) as term
			)`;
	const start = sql<number>`greatest(coalesce(${firstTerm}, 1) - ${EXCERPT_LEAD}, 1)`;
	return Effect.map(
		db
			.select({
				id: message.id,
				chatTitle: chat.title,
				automationTrigger: message.automationTrigger,
				...participantColumns,
				excerptStart: start.mapWith(Number),
				excerpt: sql<string>`substring(${searchableMessageContent} from ${start} for ${characters})`,
				contentLength: sql<number>`char_length(${searchableMessageContent})`.mapWith(Number),
			})
			.from(message)
			.innerJoin(chat, eq(chat.id, message.chatId))
			.leftJoin(
				automationRun,
				and(isNotNull(message.automationTrigger), eq(automationRun.chatId, message.chatId)),
			)
			.leftJoin(member, eq(member.id, message.authorMemberId))
			.leftJoin(bot, eq(bot.id, message.authorBotId))
			.where(among(message.id, ids)),
		(rows) =>
			new Map(
				rows.map(
					({
						id,
						chatTitle,
						automationTrigger,
						excerptStart,
						excerpt,
						contentLength,
						...author
					}) => {
						const by = automationTrigger ?? toParticipant(author);
						const shown = excerpt.replace(/\s+/g, " ").trim();
						const cutBefore = excerptStart > 1;
						const cutAfter = excerptStart - 1 + characters < contentLength;
						return [
							id,
							{
								chatTitle,
								author: messageAuthorName(by),
								excerpt: `${cutBefore ? "…" : ""}${shown}${cutAfter ? "…" : ""}`,
							},
						];
					},
				),
			),
	);
};

/** The names of the automations `ids`, by id. */
const automationNamesOf = (db: Executor, ids: readonly string[]) =>
	Effect.map(
		db
			.select({ id: automation.id, name: automation.name })
			.from(automation)
			.where(among(automation.id, ids)),
		(rows) => new Map(rows.map(({ id, name }) => [id, name])),
	);
