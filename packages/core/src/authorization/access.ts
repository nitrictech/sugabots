import { inArray, type SQL, type SQLWrapper, sql } from "drizzle-orm";
import {
	bot,
	botManager,
	botMember,
	membership,
	project,
	projectMember,
} from "../database/schema.ts";
import { outerColumn } from "../database/sql.ts";
import { rolesGrantedInProject } from "./permissions.ts";

/**
 * SQL for "`memberId` reaches the project `projectId` names", `memberId` being an
 * id or the column holding one: what `mayInProject(actor, "project.read", …)`
 * decides for one project, written again as a `where` clause. In a project
 * members made, a role grants access. A personal project also requires the
 * member's identity. Legacy shared history keeps its bot's audience.
 * A draft can only use personal projects, so publication never shares setup work.
 * The roles come from `rolesGrantedInProject`, but the
 * shape of the rule is repeated here, so a change to `mayInProject`'s shape
 * must be made here too.
 *
 * Aliased throughout, so it composes with a query that already joins any of
 * these tables, and it names the tables of the outer columns it is given, so
 * it can be selected from a query over one table.
 */
export function reachesProjectFor(
	projectId: SQLWrapper,
	memberId: string | SQLWrapper,
): SQL<boolean> {
	return sql`exists (
		select 1
		from ${project} as reach_project
		inner join workspace as reach_workspace
			on reach_workspace.id = reach_project.workspace_id and not reach_workspace.deleting
		inner join ${membership} as reach_membership
			on reach_membership.workspace_id = reach_project.workspace_id
			and reach_membership.user_id = ${outerColumn(memberId)}
			and not reach_membership.leaving
		where reach_project.id = ${outerColumn(projectId)}
			and not reach_project.deleting
			and case when reach_project.default_of_bot_id is null
				then exists (
					select 1
					from ${projectMember} as reach_project_member
					where reach_project_member.project_id = reach_project.id
						and ${inArray(sql`reach_project_member.role`, ROLES_READING_PROJECTS)}
						and reach_project_member.member_id = ${outerColumn(memberId)}
				)
				else (reach_project.personal_member_id is null or reach_project.personal_member_id = ${outerColumn(memberId)})
					and ${reachedBotFor(
						sql`reach_project.default_of_bot_id`,
						memberId,
						sql`(reach_project.personal_member_id is not null or reach_bot.visibility <> 'draft')`,
					)}
			end
	)`.mapWith(Boolean);
}

/** Candidate recipients for each kind of project, checked against current access. */
export function membersReachingProject(projectId: SQLWrapper): SQL<string> {
	// workerd limits a compound SELECT to five terms. Keep candidates in
	// a subquery so callers can union them with other recipients.
	const id = outerColumn(projectId);
	const fromBotProject = sql`from ${project} as reached_project
		inner join ${bot} as reached_bot on reached_bot.id = reached_project.default_of_bot_id
		and reached_project.id = ${id}`;
	return sql`select candidate.member_id from (
		select project_members.member_id
		from ${projectMember} as project_members
		inner join ${project} as member_project on member_project.id = project_members.project_id
		where project_members.project_id = ${id} and member_project.default_of_bot_id is null
		union all
		select coalesce(reached_project.personal_member_id, reached_bot.created_by_id)
		${fromBotProject}
		where reached_project.personal_member_id is not null
			or (reached_bot.visibility = 'personal' and reached_bot.created_by_id is not null)
		union all
		select bot_members.member_id
		${fromBotProject}
		inner join ${botMember} as bot_members on bot_members.bot_id = reached_bot.id
		where reached_project.personal_member_id is null and reached_bot.visibility = 'private'
		union all
		select workspace_members.user_id
		${fromBotProject}
		inner join ${membership} as workspace_members on workspace_members.workspace_id = reached_bot.workspace_id
		where reached_project.personal_member_id is null and reached_bot.visibility = 'public'
	) as candidate
	where ${reachesProjectFor(id, sql`candidate.member_id`)}`;
}

/**
 * SQL for "`memberId` reaches the bot `botId` names": what `reachesBot`
 * decides for one bot, written again as a `where` clause, so a change to it
 * must be made here too. System bots are reached by nobody.
 */
export function reachesBotFor(botId: SQLWrapper, memberId: string | SQLWrapper): SQL<boolean> {
	return reachedBotFor(
		botId,
		memberId,
		sql`not reach_bot.deleted and not exists (
				select 1
				from ${project} as reach_bot_default_project
				where reach_bot_default_project.default_of_bot_id = reach_bot.id
					and reach_bot_default_project.workspace_id = reach_bot.workspace_id
					and reach_bot_default_project.deleting
			)`,
	);
}

/**
 * SQL for "`memberId` reaches the bot `botId` names, or did until its deletion
 * began": who hears that it is going and retains access to their work.
 */
export function reachedBotUntilDeletionFor(
	botId: SQLWrapper,
	memberId: string | SQLWrapper,
): SQL<boolean> {
	return reachedBotFor(botId, memberId, sql`true`);
}

/** Member access to a bot, subject to the caller's project and deletion rules. */
function reachedBotFor(
	botId: SQLWrapper,
	memberId: string | SQLWrapper,
	includeBot: SQL<boolean>,
): SQL<boolean> {
	return sql`exists (
		select 1
		from ${bot} as reach_bot
		inner join ${membership} as reach_bot_membership
			on reach_bot_membership.workspace_id = reach_bot.workspace_id
			and reach_bot_membership.user_id = ${outerColumn(memberId)}
			and not reach_bot_membership.leaving
		where reach_bot.id = ${outerColumn(botId)}
			and reach_bot.system_bot_key is null
			and ${includeBot}
			and case reach_bot.visibility
				when 'public' then true
				when 'private' then ${isBotMember(sql`reach_bot.id`, memberId)}
				when 'personal' then reach_bot.created_by_id = ${outerColumn(memberId)}
				when 'draft' then reach_bot.created_by_id = ${outerColumn(memberId)}
				else false
			end
	)`.mapWith(Boolean);
}

export function isBotManager(botId: SQLWrapper, memberId: string): SQL<boolean> {
	return sql`exists (
		select 1 from ${botManager}
		where ${botManager.botId} = ${outerColumn(botId)} and ${botManager.memberId} = ${memberId}
	)`.mapWith(Boolean);
}

export function isBotMember(botId: SQLWrapper, memberId: string | SQLWrapper): SQL<boolean> {
	return sql<boolean>`exists (
		select 1 from ${botMember} as reach_bot_member
		where reach_bot_member.bot_id = ${outerColumn(botId)}
			and reach_bot_member.member_id = ${outerColumn(memberId)}
	)`.mapWith(Boolean);
}

/**
 * SQL for the ids of the members of the bot `botId` names, as
 * `BotFacts.memberIds` holds them: a private bot's members, and none for any
 * other bot, which has no `bot_member` rows.
 */
export function botMemberIds(botId: SQLWrapper): SQL<string[]> {
	return sql<string>`(
		select json_group_array(listed_bot_member.member_id)
		from ${botMember} as listed_bot_member
		where listed_bot_member.bot_id = ${outerColumn(botId)}
	)`.mapWith((stored): string[] => JSON.parse(stored));
}

/**
 * The columns of a placed chat, or an alias of it, that whether
 * somebody reaches it is decided from.
 */
interface ChatReachColumns {
	projectId: SQLWrapper;
}

/**
 * SQL for "`memberId` reaches the chat `row`": the project rule for a
 * project's chat, an automation feed and a run, a bot's default project
 * included. A system bot's chat is in no project, so nobody reaches it.
 */
export function reachesChatFor(row: ChatReachColumns, memberId: string | SQLWrapper): SQL<boolean> {
	return reachesProjectFor(row.projectId, memberId);
}

/** True only for the project_member row whose departure would orphan a project. */
export const isSoleProjectManager = () =>
	sql<boolean>`case when ${projectMember.role} = 'manager' then not exists (
	select 1 from ${projectMember} as other
	inner join ${membership} as active
		on active.workspace_id = other.workspace_id and active.user_id = other.member_id
		and not active.leaving
	where other.project_id = ${projectMember.projectId}
		and other.member_id <> ${projectMember.memberId}
		and other.role = 'manager'
 ) else false end`.mapWith(Boolean);

/** Roles that reach a project once they have been added to it. */
const ROLES_READING_PROJECTS = rolesGrantedInProject("project.read");
