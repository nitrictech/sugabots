export * as WorkspaceSearch from "./workspace-search.ts";

import type { WorkspaceSearchResults } from "@sugabots/contracts/workspace-search";
import { and, desc, eq, isNotNull, isNull, type SQL, type SQLWrapper, sql } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";
import { type Executor, query, serviceOperations } from "../../database/database.ts";
import {
	automation,
	automationFeed,
	bot,
	type ChatFileRow,
	chat,
	chatFile,
	chatParticipant,
	file,
	member,
	project,
	projectChat,
} from "../../database/schema.ts";
import { escapeLike, outerColumn } from "../../database/sql.ts";
import type { ReachSet } from "../../proofs/reach-set.ts";
import { processLayer, Tier } from "../../tiers.ts";

/**
 * Finds what a member reaches across a workspace by name, for an operation
 * that proved what its reader reaches.
 */
export interface Interface {
	/**
	 * The chats, automations and files `reach` reaches whose names hold every
	 * word of `words`, a chat's participants' names counting as its own. Each
	 * kind comes best first: names starting with the words, then names holding
	 * them, then the most recently changed.
	 */
	readonly search: <P, W>(
		reach: ReachSet<P, W>,
		words: string,
	) => Effect.Effect<WorkspaceSearchResults>;
}

export class Service extends Context.Service<Service, Interface>()(
	"@sugabots/core/WorkspaceSearch",
) {
	declare readonly [Tier]: "process";
}

export const make = Effect.gen(function* () {
	const operation = yield* serviceOperations<Interface>("WorkspaceSearch");
	return Service.of({
		search: (reach, words) =>
			operation(
				"search",
				Effect.gen(function* () {
					const match = nameMatch(words);
					if (!match) return NOTHING_FOUND;
					const projectIds = yield* query((db) => reachedProjects(db, reach));
					if (projectIds.length === 0) return NOTHING_FOUND;
					const chats = yield* query((db) => foundChats(db, projectIds, match));
					const automations = yield* query((db) => foundAutomations(db, projectIds, match));
					const files = yield* foundFiles(projectIds, match);
					return {
						chats: chats.map((found) => ({
							...found,
							resolvedAt: found.resolvedAt?.toISOString() ?? null,
						})),
						automations,
						files,
					};
				}),
			),
	});
});

export const layerNoDeps = processLayer(Layer.effect(Service, make));

export const layer = layerNoDeps;

/** The most of each kind a search returns. */
const FOUND_OF_EACH_KIND = 20;

const NOTHING_FOUND: Readonly<WorkspaceSearchResults> = { chats: [], automations: [], files: [] };

/** How a search matches a name, and puts the best first. */
interface NameMatch {
	/** SQL for "`text` holds every word searched for". */
	readonly holds: (text: SQLWrapper) => SQL<boolean>;
	/** SQL to order by, ascending: the name starts with the words, holds them, or neither. */
	readonly rank: (name: SQLWrapper) => SQL<number>;
}

/** How to match `words` in names; none when no word is left. */
function nameMatch(words: string): NameMatch | undefined {
	const terms = nameTerms(words);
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
 * The words a name must hold, each as typed. Quotes only group words, and
 * any name that holds the words they group holds each of them, so they are
 * dropped; but a name may well say `OR` or have a word starting with `-`.
 */
function nameTerms(words: string): string[] {
	return words
		.replaceAll('"', " ")
		.split(/\s+/)
		.filter((term) => term !== "");
}

/**
 * SQL for "`column` is one of `ids`", sent as one array parameter, so
 * Postgres plans with the ids themselves. With none it is false, as the
 * driver can't send an empty array.
 */
const among = (column: SQLWrapper, ids: readonly string[]) =>
	ids.length === 0 ? sql<boolean>`false` : sql<boolean>`${column} = any(${sql.param(ids)}::uuid[])`;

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
const foundChats = (db: Executor, projectIds: readonly string[], match: NameMatch) =>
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
		.limit(FOUND_OF_EACH_KIND);

/** The reached projects' automations that are still there, found by name. */
const foundAutomations = (db: Executor, projectIds: readonly string[], match: NameMatch) =>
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
		.limit(FOUND_OF_EACH_KIND);

/**
 * The files the reached projects' Files list, found by name, as
 * `Files.listInProject` lists them: those bots wrote, which are their
 * projects', and those sent on messages in their chats and automations'
 * feeds, as no chat serves a file sent in a run. The best named come first.
 *
 * The chats that serve sent files are read first and their ids sent with
 * that query, as the history search sends the chats it searches, so Postgres
 * reads only these chats' files, by their index.
 */
const foundFiles = (projectIds: readonly string[], match: NameMatch) =>
	Effect.gen(function* () {
		const written = yield* query((db) => writtenFilesNamed(db, projectIds, match));
		const automationIds = yield* query((db) => automationsIn(db, projectIds));
		const serving = yield* query((db) => chatsServingSentFiles(db, projectIds, automationIds));
		const projectOf = new Map(serving.map(({ chatId, projectId }) => [chatId, projectId]));
		const sent =
			serving.length === 0
				? []
				: yield* query((db) => sentFilesNamed(db, [...projectOf.keys()], match));
		return [
			...written.map(({ rank, updatedAt, ...found }) => ({ rank, updatedAt, found })),
			...sent.map(({ rank, updatedAt, ...row }) => ({
				rank,
				updatedAt,
				found: toFoundSentFile(row, projectOf.get(row.chatId)),
			})),
		]
			.sort(bestNamedFirst)
			.slice(0, FOUND_OF_EACH_KIND)
			.map(({ found }) => found);
	});

/**
 * The ids of the reached projects' automations, deleted ones included, as
 * their feeds keep what was sent in them.
 */
const automationsIn = (db: Executor, projectIds: readonly string[]) =>
	Effect.map(
		db
			.select({ id: automation.id })
			.from(automation)
			.where(among(automation.projectId, projectIds)),
		(rows) => rows.map(({ id }) => id),
	);

/** The files bots wrote in the reached projects, by title. */
const writtenFilesNamed = (db: Executor, projectIds: readonly string[], match: NameMatch) =>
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
		.where(and(among(file.projectId, projectIds), match.holds(file.title)))
		.orderBy(match.rank(file.title), desc(file.updatedAt), desc(file.id))
		.limit(FOUND_OF_EACH_KIND);

/**
 * The chats that serve the files sent on their messages in the reached
 * projects, each with its project: their chats and their automations' feeds.
 */
const chatsServingSentFiles = (
	db: Executor,
	projectIds: readonly string[],
	automationIds: readonly string[],
) => {
	const chats = db
		.select({ chatId: projectChat.chatId, projectId: projectChat.projectId })
		.from(projectChat)
		.where(among(projectChat.projectId, projectIds));
	const feeds = db
		.select({ chatId: automationFeed.chatId, projectId: automation.projectId })
		.from(automationFeed)
		.innerJoin(automation, eq(automation.id, automationFeed.automationId))
		.where(among(automationFeed.automationId, automationIds));
	return chats.unionAll(feeds);
};

/** The files sent on messages in `chatIds`, by the name they were sent with. */
const sentFilesNamed = (db: Executor, chatIds: readonly string[], match: NameMatch) =>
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
			),
		)
		.orderBy(match.rank(chatFile.name), desc(chatFile.updatedAt), desc(chatFile.id))
		.limit(FOUND_OF_EACH_KIND);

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
function toFoundSentFile(
	row: Pick<ChatFileRow, "id" | "chatId" | "kind" | "name">,
	projectId: string | undefined,
): FoundFile {
	if (projectId === undefined) {
		throw new Error(`File ${row.id} is not one a project's Files list`);
	}
	return { ...row, projectId };
}
