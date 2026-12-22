import { type SQL, type SQLWrapper, sql } from "drizzle-orm";
import {
	reachedBotUntilDeletionFor,
	reachesBotFor,
	reachesChatFor,
	reachesProjectFor,
} from "../authorization/access.ts";
import { bot, project, projectBot } from "../database/schema.ts";
import { among, outerColumn } from "../database/sql.ts";
import type { Principal, TurnAdmission } from "../principal.ts";
import type { Approved } from "./approved.ts";
import { admittedProjectReach, botRemovalStarted } from "./facts.ts";
import type { InWorkspace } from "./in-workspace.ts";
import { defineProof, type Named, type Proof } from "./proof.ts";
import { webhookReachesChat } from "./webhook-chats.ts";

/** The columns of a chat, or an alias of `placedChat`, that whether it is reached is decided from. */
export interface ChatColumns {
	readonly id: SQLWrapper;
	readonly kind: SQLWrapper;
	readonly rootChatId: SQLWrapper;
	readonly projectId: SQLWrapper;
}

/**
 * The projects, chats and bots P reaches in the workspace W, within its
 * bounds, as SQL that list services filter by: what reaching each one alone
 * would allow, so a list across projects, such as search, shows a bot's
 * asker nothing outside the turn's bounds.
 */
export interface ReachSet<P, W> extends Proof<"ReachSet", [P, W]> {
	readonly principal: Named<P, Principal>;
	readonly workspace: Named<W, string>;
	/** SQL for "P reaches this project of W", given the column naming it. */
	readonly reachesProject: (projectId: SQLWrapper) => SQL<boolean>;
	/** SQL for "P reaches this chat of W", given its columns. */
	readonly reachesChat: (chat: ChatColumns) => SQL<boolean>;
	/** SQL for "P reaches this bot of W", given the column naming it. */
	readonly reachesBot: (botId: SQLWrapper) => SQL<boolean>;
	/**
	 * SQL for "P hears about this bot of W": reaches it, or, as a member, did
	 * until its deletion began, so a stream tells them it is going.
	 */
	readonly hearsAboutBot: (botId: SQLWrapper) => SQL<boolean>;
}

const ReachSetProof = defineProof("ReachSet");

const never = () => sql<boolean>`false`;

/** SQL for "the project `projectId` names is in the workspace `workspaceId`". */
const projectInWorkspace = (projectId: SQLWrapper, workspaceId: string) =>
	sql<boolean>`exists (
		select 1 from ${project} as reach_set_project
		where reach_set_project.id = ${outerColumn(projectId)} and reach_set_project.workspace_id = ${workspaceId}
	)`;

/**
 * SQL for "the bot `botId` reaches the project `projectId` names": one it is
 * in, including its own project; a personal bot, whatever its
 * creator reaches, so only acting for `askerId`.
 */
export const botReachesProject = (
	projectId: SQLWrapper,
	botId: string | SQLWrapper,
	askerId: string | SQLWrapper | null,
) =>
	sql<boolean>`exists (
		select 1 from ${bot} as working_bot
		where working_bot.id = ${outerColumn(botId)}
			and not ${botRemovalStarted(sql`working_bot.id`)}
			and case when working_bot.visibility = 'personal'
				then working_bot.created_by_id = ${askerId === null ? null : outerColumn(askerId)}
				else ${projectHasBot(projectId, sql`working_bot.id`)}
			end
	)`;

/** SQL for "the bot `botId` names is the bot `ownBotId`, or one the project `projectId` has". */
const ownOrProjectBot = (botId: SQLWrapper, ownBotId: string, projectId: string) =>
	sql<boolean>`(${outerColumn(botId)} = ${ownBotId} or ${projectHasBot(projectId, botId)})`;

const projectHasBot = (projectId: string | SQLWrapper, botId: string | SQLWrapper) =>
	sql<boolean>`exists (
		select 1 from ${projectBot} as reach_set_bot
		where reach_set_bot.project_id = ${outerColumn(projectId)}
			and reach_set_bot.bot_id = ${outerColumn(botId)}
	)`;

/** A bot's original project determines who can read its configuration. */
export const admittedBotProjects = (admission: TurnAdmission) =>
	new Map(
		Object.entries(admission.projects).flatMap(([id, { project, memberReaches }]) =>
			project.defaultOf && memberReaches ? [[project.defaultOf.id, id] as const] : [],
		),
	);

/** Admission limits a turn's reach. A saved grant never replaces the current access check. */
function predicatesOf(principal: Principal, projectIds?: readonly string[]) {
	const live = currentPredicates(principal, projectIds);
	if (
		(principal._tag !== "BotForAsker" && principal._tag !== "AutomationRun") ||
		!principal.admission
	)
		return live;
	const { admission } = principal;
	const projects = Object.keys(admission.projects).filter(
		(id) => admittedProjectReach(principal, id) === "reaches",
	);
	const bots =
		principal._tag === "AutomationRun"
			? admission.chatProjectBotIds
			: [...admittedBotProjects(admission).keys()];
	return {
		reachesProject: (id: SQLWrapper) =>
			sql<boolean>`(${among(id, projects)} and ${live.reachesProject(id)})`,
		reachesChat: (chat: ChatColumns) =>
			sql<boolean>`(${among(chat.projectId, projects)} and ${live.reachesChat(chat)})`,
		reachesBot: (id: SQLWrapper) => sql<boolean>`(${among(id, bots)} and ${live.reachesBot(id)})`,
	};
}

/** The predicates for `principal`, before each is kept to the workspace. */
function currentPredicates(principal: Principal, projectIds?: readonly string[]) {
	switch (principal._tag) {
		case "UserSession":
			return {
				reachesProject: (projectId: SQLWrapper) => reachesProjectFor(projectId, principal.userId),
				reachesChat: (chat: ChatColumns) => reachesChatFor(chat, principal.userId),
				reachesBot: (botId: SQLWrapper) => reachesBotFor(botId, principal.userId),
			};
		case "BotForAsker": {
			const { asker, bounds } = principal;
			const withinBounds = (projectId: SQLWrapper) =>
				bounds.kind !== "chat"
					? among(projectId, projectIds ?? [bounds.project])
					: sql<boolean>`(${outerColumn(projectId)} = ${bounds.project} and ${botReachesProject(projectId, principal.bot, asker)})`;
			return {
				reachesProject: (projectId: SQLWrapper) =>
					sql<boolean>`(${withinBounds(projectId)} and ${reachesProjectFor(projectId, asker)})`,
				reachesChat: (chat: ChatColumns) =>
					sql<boolean>`(${withinBounds(chat.projectId)} and ${reachesChatFor(chat, asker)})`,
				reachesBot: (botId: SQLWrapper) =>
					bounds.kind === "member"
						? reachesBotFor(botId, asker)
						: sql<boolean>`(${reachesBotFor(botId, asker)} and ${ownOrProjectBot(botId, principal.bot, bounds.project)})`,
			};
		}
		case "AutomationRun": {
			const { project: runProject } = principal.bounds;
			const runProjectIsActive = sql<boolean>`exists (
				select 1 from ${project} as reach_set_run_project
				where reach_set_run_project.id = ${runProject}
					and not reach_set_run_project.deleting
			)`;
			const reachesProject = (projectId: SQLWrapper) =>
				sql<boolean>`(${outerColumn(projectId)} = ${runProject}
					and ${runProjectIsActive}
					and ${botReachesProject(projectId, principal.bot, null)})`;
			return {
				reachesProject,
				reachesChat: (chat: ChatColumns) => reachesProject(chat.projectId),
				reachesBot: (botId: SQLWrapper) =>
					sql<boolean>`(${runProjectIsActive}
						and ${ownOrProjectBot(botId, principal.bot, runProject)}
						and not ${botRemovalStarted(botId)}
						and exists (
						select 1 from ${bot} as reach_set_talked where reach_set_talked.id = ${outerColumn(botId)} and reach_set_talked.system_bot_key is null
					))`,
			};
		}
		case "WebhookCall":
			return {
				reachesProject: never,
				reachesChat: (chat: ChatColumns) => webhookReachesChat(principal, chat.id),
				reachesBot: never,
			};
		case "SystemWork": {
			const { work } = principal;
			return {
				reachesProject: never,
				reachesChat: (chat: ChatColumns) =>
					work.kind === "compaction"
						? sql<boolean>`${outerColumn(chat.id)} = ${work.chat}`
						: never(),
				reachesBot: never,
			};
		}
	}
}

export const projectReachPredicate = (principal: Principal, projectId: SQLWrapper): SQL<boolean> =>
	predicatesOf(principal).reachesProject(projectId);

export const proveReachSet = <P, W, X>(
	inWorkspace: InWorkspace<P, W>,
	approved?: Approved<
		NoInfer<P>,
		X,
		[NoInfer<W>],
		"workspaces.guide" | "workspaces.searchInChat" | "chats.searchHistory"
	>,
): ReachSet<P, W> => {
	const workspaceId = inWorkspace.workspace.value;
	const predicates = predicatesOf(inWorkspace.principal.value, approved?.directAccess?.projectIds);
	const inWorkspaceBot = (botId: SQLWrapper) =>
		sql<boolean>`exists (select 1 from ${bot} as reach_set_workspace_bot where reach_set_workspace_bot.id = ${outerColumn(botId)} and reach_set_workspace_bot.workspace_id = ${workspaceId})`;
	return ReachSetProof.prove([inWorkspace.principal, inWorkspace.workspace], {
		principal: inWorkspace.principal,
		workspace: inWorkspace.workspace,
		reachesProject: (projectId: SQLWrapper) =>
			sql<boolean>`(${projectInWorkspace(projectId, workspaceId)} and ${predicates.reachesProject(projectId)})`.mapWith(
				Boolean,
			),
		reachesChat: (chat: ChatColumns) =>
			sql<boolean>`(${projectInWorkspace(chat.projectId, workspaceId)} and ${predicates.reachesChat(chat)})`.mapWith(
				Boolean,
			),
		reachesBot: (botId: SQLWrapper) =>
			sql<boolean>`(${inWorkspaceBot(botId)} and ${predicates.reachesBot(botId)})`.mapWith(Boolean),
		hearsAboutBot: (botId: SQLWrapper) => {
			const principal = inWorkspace.principal.value;
			const hears =
				principal._tag === "UserSession"
					? reachedBotUntilDeletionFor(botId, principal.userId)
					: predicates.reachesBot(botId);
			return sql<boolean>`(${inWorkspaceBot(botId)} and ${hears})`.mapWith(Boolean);
		},
	});
};
