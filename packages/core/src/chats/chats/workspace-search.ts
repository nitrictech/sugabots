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
import { Context, Duration, Effect, Layer, Semaphore } from "effect";
import { type Executor, queryCatching, serviceOperations } from "../../database/database.ts";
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
import { among, escapeLike, likeEscaped, outerColumn } from "../../database/sql.ts";
import type { Principal } from "../../principal.ts";
import type { ReachSet } from "../../proofs/reach-set.ts";
import { processLayer, Tier } from "../../tiers.ts";
import { TRIGGER_DATA_HEADING } from "../automations/automation.ts";
import { participantColumns, toParticipant } from "../store/participants.ts";
import {
	fromMessageIndex,
	fullTextPhrase,
	holdsEvery,
	messageRowId,
	outsideTurnPrompt,
	searchTerms,
	wordMatch,
	wordsOf,
} from "./search-history.ts";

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
							(db) => searchIn(db, reach, words.trim(), size),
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
						// takes it out of the queue, or stops it before its next statement.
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
 * The most searches run at once. More wait their turn, so a burst of them
 * doesn't put all their statements between the work members wait on, such as
 * sending messages.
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
	const prefix = `${escapeLike(terms.join(" "))}%`;
	const holds = (text: SQLWrapper) => holdsEvery(text, terms) ?? sql<boolean>`1`;
	return {
		holds,
		rank: (name) =>
			sql<number>`case when ${likeEscaped(name, prefix)} then 0 when ${holds(name)} then 1 else 2 end`,
	};
}

/**
 * The projects of the workspace `reach` reaches, read first so each kind is
 * read from them rather than from every match in the database. No index on
 * projects covers both kinds, so each is read by its own: the projects members
 * made by their addresses, and bots' default projects through the bots.
 */
const reachedProjects = <P, W>(db: Executor, reach: ReachSet<P, W>) =>
	Effect.gen(function* () {
		const workspaceId = reach.workspace.value;
		const madeByMembers = yield* db
			.select({ id: sql<string>`${project.id}` })
			// Without statistics, SQLite would read every workspace's member-made projects
			// by `project_default_of_bot_idx`, as `default_of_bot_id is null` looks like one key.
			.from(sql`${project} indexed by project_slug_idx`)
			.where(
				and(
					eq(project.workspaceId, workspaceId),
					isNull(project.defaultOfBotId),
					reach.reachesProject(project.id),
				),
			);
		const botsDefaults = yield* db
			.select({ id: project.id })
			.from(bot)
			.innerJoin(project, eq(project.defaultOfBotId, bot.id))
			.where(and(eq(bot.workspaceId, workspaceId), reach.reachesProject(project.id)));
		return [...madeByMembers, ...botsDefaults].map(({ id }) => id);
	});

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
 * as the history search sends the chats it searches, so each reads only
 * these chats' messages and files.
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
		select group_concat(participating_member.name, ' ')
		from ${chatParticipant} as member_participant
		inner join ${member} as participating_member on participating_member.id = member_participant.member_id
		where member_participant.chat_id = ${outerColumn(chat.id)} and member_participant.member_id is not null
	),
	(
		select group_concat(participating_bot.name, ' ')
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
				found: toFoundMessageFile(row, projectOf.get(row.chatId)),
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
	projectId: string | undefined,
): FoundFile {
	if (projectId === undefined) {
		throw new Error(`File ${row.id} is not one a project's Files list`);
	}
	return { ...row, projectId };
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
					if (!best) return [];
					return [
						{
							kind: "chat",
							candidate: best,
							shown: candidates.sort(byNewest).slice(0, size.perChat),
							matches: candidates.length,
							chatId,
							projectId: projectOf.get(chatId) ?? "",
						},
					];
				},
			),
			...ran.flatMap((candidate): Chosen[] => {
				const feedId = feedOf.get(candidate.automationId);
				if (feedId === undefined) return [];
				return [{ kind: "run", candidate, feedId, projectId: projectOf.get(feedId) ?? "" }];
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
	/** Where it was stored, which orders messages written in the same millisecond. */
	readonly storedAt: number;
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

/**
 * What a search reads of a message: for an automation's trigger, the
 * instructions its run accepted and the original trigger JSON after the last
 * heading, which stays the original even when the instructions quote that
 * heading or an upgrade renames a trigger field; for any other, what it says.
 */
function searchableContent(row: {
	readonly content: string;
	readonly automationTrigger: unknown;
	readonly runInstructions: string | null;
}): string {
	const { content, runInstructions } = row;
	if (
		row.automationTrigger === null ||
		runInstructions === null ||
		content === runInstructions ||
		!content.includes(TRIGGER_DATA_HEADING)
	) {
		return content;
	}
	return `${runInstructions}\n${content.split(TRIGGER_DATA_HEADING).at(-1)}`;
}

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
			storedAt: messageRowId,
			fullText: match.fullText,
			rank: match.rank,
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
		.orderBy(desc(message.createdAt), desc(messageRowId))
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
) =>
	Effect.gen(function* () {
		const runChats = listing.flatMap(({ chatId, inRun, feedId }) =>
			inRun && feedId !== null ? [chatId] : [],
		);
		const feeds = listing.flatMap(({ chatId, automationId, inRun }) =>
			automationId !== null && !inRun ? [chatId] : [],
		);
		const finishedMatch = and(eq(message.status, "complete"), match.text, searchable);
		const fields = {
			id: message.id,
			createdAt: message.createdAt,
			storedAt: messageRowId,
			fullText: match.fullText,
			rank: match.rank,
			runId: automationRun.id,
			runChatId: automationRun.chatId,
			automationId: automationRun.automationId,
			acceptedAt: automationRun.acceptedAt,
		};
		// The content indexes find candidates. A trigger that matches only on its delivery note
		// drops out in the second check, before it can affect a run's rank or count.
		const inRunChats = yield* db
			.select({
				...fields,
				// Only a trigger's is checked again, so only a trigger's is read.
				content: sql<
					string | null
				>`case when ${message.automationTrigger} is null then null else ${message.content} end`,
				automationTrigger: message.automationTrigger,
				runInstructions: automationRun.instructions,
				wordsFound: wordsFoundIn(match),
			})
			.from(message)
			.innerJoin(automationRun, eq(automationRun.chatId, message.chatId))
			.where(and(among(message.chatId, runChats), finishedMatch));
		const postedToFeeds = yield* db
			.select(fields)
			.from(message)
			.innerJoin(automationRun, eq(automationRun.id, message.runId))
			.innerJoin(
				automationFeed,
				and(
					eq(automationFeed.chatId, message.chatId),
					eq(automationFeed.automationId, automationRun.automationId),
				),
			)
			.where(and(among(message.chatId, feeds), finishedMatch));
		const matched = [
			...inRunChats.flatMap(
				({ content, automationTrigger, runInstructions, wordsFound, ...row }) => {
					if (automationTrigger === null) return [row];
					const text = searchableContent({
						content: content ?? "",
						automationTrigger,
						runInstructions,
					});
					const fullText = holdsWords(text, match.fullTextWords, wordsFound);
					const found = textMatches(text, match, fullText);
					return found ? [{ ...row, fullText, rank: fullText ? row.rank : 0 }] : [];
				},
			),
			...postedToFeeds,
		];
		return newestRunsBest(matched);
	});

/** A message `runMatches` found, in the run it came from. */
interface RunMessage extends Candidate {
	readonly runId: string;
	readonly runChatId: string;
	readonly automationId: string;
	readonly acceptedAt: Date;
}

/**
 * For each automation in `matched`, the best message of its newest run, with
 * how many earlier runs matched and how many messages matched in all.
 */
function newestRunsBest(matched: readonly RunMessage[]): RunMatch[] {
	return [...Map.groupBy(matched, ({ automationId }) => automationId).values()].flatMap(
		(messages) => {
			const [newest] = messages.toSorted(
				(one, other) =>
					other.acceptedAt.getTime() - one.acceptedAt.getTime() ||
					descending(one.runId, other.runId),
			);
			if (!newest) return [];
			const [best] = messages
				.filter(({ runId }) => runId === newest.runId)
				.sort(
					(one, other) =>
						Number(other.fullText) - Number(one.fullText) ||
						other.rank - one.rank ||
						byNewest(one, other),
				);
			if (!best) return [];
			const runs = new Set(messages.map(({ runId }) => runId)).size;
			return [
				{
					id: best.id,
					createdAt: best.createdAt,
					storedAt: best.storedAt,
					fullText: best.fullText,
					rank: best.rank,
					runChatId: best.runChatId,
					automationId: best.automationId,
					earlierRuns: runs - 1,
					matches: matched.length,
				},
			];
		},
	);
}

/**
 * SQL for the forms of each of `match.fullTextWords` a trigger message holds, as a
 * JSON array of `[word's index, message with each form marked]`: the
 * full-text index matches a stemmed form, which is then looked for in the
 * part of the message a search reads. Null for any other message.
 */
function wordsFoundIn(match: MessageMatch) {
	const phrases = JSON.stringify(match.fullTextWords.map(fullTextPhrase));
	// One FTS query a word: highlight() can't be read inside an aggregate over its own query.
	return sql<string | null>`case when ${message.automationTrigger} is null then null else (
		select json_group_array(json_array(phrase.key, ${fromMessageIndex(
			"message_search",
			sql`phrase.value`,
			sql`highlight(message_search, 0, ${FORM_START}, ${FORM_END})`,
		)}))
		from json_each(${phrases}) as phrase
	) end`;
}

/**
 * Whether `text` holds every one of `words` as the full-text index matched
 * it: the same word, ignoring case, as one of the forms `wordsFound`
 * (from `wordsFoundIn`) marks in the whole message.
 */
function holdsWords(text: string, words: readonly string[], wordsFound: string | null): boolean {
	if (words.length === 0 || wordsFound === null) return false;
	const forms = new Map<number, Set<string>>();
	for (const [index, marked] of JSON.parse(wordsFound) as [number, string | null][]) {
		const found = forms.get(index) ?? new Set<string>();
		for (const [, form = ""] of marked?.matchAll(MARKED_FORM) ?? []) {
			found.add(form.toLowerCase());
		}
		forms.set(index, found);
	}
	const held = new Set(wordsOf(text).map((word) => word.toLowerCase()));
	return words.every((_, index) =>
		[...(forms.get(index) ?? [])].some((form) => {
			const parts = wordsOf(form);
			return parts.length > 0 && parts.every((part) => held.has(part));
		}),
	);
}

/** What `wordsFoundIn` marks each form with: private-use characters, which no message is expected to hold. */
const FORM_START = "\uE000";
const FORM_END = "\uE001";
const MARKED_FORM = new RegExp(`${FORM_START}([^${FORM_END}]*)${FORM_END}`, "gu");

/**
 * Whether `text` matches as `match.text` matches a message's content: every
 * short word in it, and every long word in it too or all of them as words.
 */
function textMatches(text: string, match: MessageMatch, fullText: boolean): boolean {
	const holds = (term: string) => indexOfIgnoringCase(text, term) !== undefined;
	const longWords = match.longTerms.length > 0 && match.longTerms.every(holds);
	return match.shortTerms.every(holds) && (longWords || fullText);
}

/** Orders candidates best first: matched as words, then by rank, then as `byNewest` does. */
function byBestMatch(one: Candidate, other: Candidate): number {
	return (
		Number(other.fullText) - Number(one.fullText) || other.rank - one.rank || byNewest(one, other)
	);
}

/** Orders candidates newest first, then the one stored later, then by id. */
function byNewest(one: Candidate, other: Candidate): number {
	return (
		other.createdAt.getTime() - one.createdAt.getTime() ||
		other.storedAt - one.storedAt ||
		descending(one.id, other.id)
	);
}

/** Orders `one` after `other` when it is smaller, before when larger. */
function descending(one: string, other: string): number {
	return one === other ? 0 : one < other ? 1 : -1;
}

/**
 * Who wrote the messages `ids`, the title of the chat each is in, and about
 * `characters` of each around the first of `terms` it holds as written, or
 * its start when it holds none, such as when it matched another form of a word.
 */
const messagesShown = (
	db: Executor,
	ids: readonly string[],
	terms: readonly string[],
	characters: number,
) =>
	Effect.map(
		db
			.select({
				id: message.id,
				chatTitle: chat.title,
				content: message.content,
				automationTrigger: message.automationTrigger,
				runInstructions: automationRun.instructions,
				...participantColumns,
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
				rows.map(({ id, chatTitle, content, automationTrigger, runInstructions, ...author }) => {
					const by = automationTrigger ?? toParticipant(author);
					const text = searchableContent({ content, automationTrigger, runInstructions });
					return [
						id,
						{
							chatTitle,
							author: messageAuthorName(by),
							excerpt: excerptOf(text, terms, characters),
						},
					];
				}),
			),
	);

/**
 * About `characters` of `text` around the first of `terms` it holds, ignoring
 * case, its whitespace collapsed, with "…" where it was cut.
 */
function excerptOf(text: string, terms: readonly string[], characters: number): string {
	const firstTerm = Math.min(
		...terms.map((term) => indexOfIgnoringCase(text, term) ?? Number.POSITIVE_INFINITY),
	);
	const letters = Array.from(text);
	const leading = Number.isFinite(firstTerm) ? Array.from(text.slice(0, firstTerm)).length : 0;
	const start = Math.max(leading - EXCERPT_LEAD, 0);
	const shown = letters
		.slice(start, start + characters)
		.join("")
		.replace(/\s+/g, " ")
		.trim();
	const cutBefore = start > 0;
	const cutAfter = start + characters < letters.length;
	return `${cutBefore ? "…" : ""}${shown}${cutAfter ? "…" : ""}`;
}

/** Where `term` first is in `text`, ignoring case, or undefined when it isn't. */
function indexOfIgnoringCase(text: string, term: string): number | undefined {
	const found = text.search(new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "iu"));
	return found === -1 ? undefined : found;
}

/** The names of the automations `ids`, by id. */
const automationNamesOf = (db: Executor, ids: readonly string[]) =>
	Effect.map(
		db
			.select({ id: automation.id, name: automation.name })
			.from(automation)
			.where(among(automation.id, ids)),
		(rows) => new Map(rows.map(({ id, name }) => [id, name])),
	);
