/**
 * What the provers decide from: a project with its workspace, and the places
 * in it of the member and the bot a principal stands for, loaded in one
 * query; and the rules that turn those facts into reach and permissions.
 *
 * The rules come from the grant tables in `authorization/permissions.ts`,
 * except where the architecture docs differ from them, which each rule here
 * says. Nothing in this file makes a proof: each prover's own file does. What
 * the API tells a member they may do is decided by these rules too
 * (`shown-permissions.ts`).
 */

import {
	administersWorkspace,
	type ProjectRole,
	type ProjectVisibility,
	type WorkspaceRole,
} from "@sugabots/contracts";
import {
	and,
	eq,
	isNotNull,
	isNull,
	ne,
	not,
	notInArray,
	or,
	type SQL,
	type SQLWrapper,
	sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import { Effect } from "effect";
import {
	askerOf,
	canWriteBrief,
	hasMemberBounds,
	type TurnFacts,
} from "../authentication/turn-facts.ts";
import {
	botMemberIds,
	isBotManager,
	isBotMember,
	reachesProjectFor,
} from "../authorization/access.ts";
import {
	type Actor,
	type BotFacts,
	mayInProject,
	mayOnBot,
	type ProjectPermission,
	personalBotCreator,
	reachesBot,
} from "../authorization/permissions.ts";
import type { Executor } from "../database/database.ts";
import {
	automation,
	bot,
	membership,
	project,
	projectBot,
	projectMember,
	workspace,
} from "../database/schema.ts";
import { among, outerColumn } from "../database/sql.ts";
import { isUuid } from "../ids/ids.ts";
import type { BotPrincipal, Principal, StoredTurnAdmission, TurnBounds } from "../principal.ts";

/** A project as reach is decided: its workspace and, for a bot’s own project, that bot. */
export interface ProjectFacts {
	readonly id: string;
	readonly workspace: string;
	/** Whether anyone in the workspace may find and join it, or only those invited. */
	readonly visibility: ProjectVisibility;
	readonly personalMemberId: string | null;
	readonly defaultOf: (BotFacts & { readonly id: string }) | null;
}

/** Permission checks also apply before a member opens their personal project. */
export type ProjectAccess = Pick<ProjectFacts, "defaultOf" | "personalMemberId" | "visibility">;

/** The member's workspace and project roles, checked independently. */
export interface MemberPlace {
	readonly actor: Actor;
	readonly projectRole: ProjectRole | null;
}

/** A bot's place: its workspace, whether the project has it, and who it is for if it is personal. */
export interface BotPlace extends Pick<BotFacts, "visibility" | "createdById"> {
	readonly id: string;
	readonly workspace: string;
	readonly inProject: boolean;
	readonly usesComputer: boolean;
	readonly deleting: boolean;
}

export interface ReachFacts {
	readonly project: ProjectFacts & { readonly name: string };
	readonly member: MemberPlace | undefined;
	readonly bot: BotPlace | undefined;
}

const defaultOfBot = alias(bot, "reach_default_of_bot");
const actingBot = alias(bot, "reach_acting_bot");

/**
 * A project, which `projectId` names as an id or a subquery, with the places
 * in it of `who.member` and `who.bot`, in one query. `undefined` when there is
 * no such project.
 */
export const reachFacts = (
	db: Executor,
	projectId: string | SQL,
	who: { readonly member?: string; readonly bot?: string },
	forDeletion = false,
	contains?: SQL,
) =>
	Effect.gen(function* () {
		if (typeof projectId === "string" && !isUuid(projectId)) return undefined;
		const [facts] = yield* reachFactsWhere(
			db,
			and(
				eq(project.id, projectId),
				forDeletion ? undefined : eq(project.deleting, false),
				contains,
			),
			who,
			1,
		);
		return facts;
	});

/** Approval lists need workspace projects, legacy bots and only this member's private work. */
export const reachFactsIn = (db: Executor, workspaceId: string, memberId: string) =>
	isUuid(workspaceId) && isUuid(memberId)
		? reachFactsWhere(
				db,
				and(
					eq(project.workspaceId, workspaceId),
					eq(project.deleting, false),
					or(isNull(project.personalMemberId), eq(project.personalMemberId, memberId)),
				),
				{ member: memberId },
			)
		: Effect.succeed([]);

/** The projects `where` picks, each with the places in it of `who.member` and `who.bot`. */
const reachFactsWhere = (
	db: Executor,
	where: SQL | undefined,
	who: { readonly member?: string; readonly bot?: string },
	limit?: number,
) =>
	Effect.gen(function* () {
		const memberId = who.member && isUuid(who.member) ? who.member : null;
		const botId = who.bot && isUuid(who.bot) ? who.bot : null;
		const selected = db
			.select({
				id: project.id,
				name: project.name,
				workspace: project.workspaceId,
				visibility: project.visibility,
				personalMemberId: project.personalMemberId,
				defaultOfId: defaultOfBot.id,
				defaultOfDeleted: defaultOfBot.deleted,
				defaultOfVisibility: defaultOfBot.visibility,
				defaultOfCreatedBy: defaultOfBot.createdById,
				defaultOfAssistantOf: defaultOfBot.assistantOf,
				defaultOfHasMember: memberId
					? isBotMember(defaultOfBot.id, memberId)
					: sql<boolean>`false`.mapWith(Boolean),
				role: membership.role,
				projectRole: projectMember.role,
				botWorkspace: actingBot.workspaceId,
				botVisibility: actingBot.visibility,
				botCreatedBy: actingBot.createdById,
				botUsesComputer:
					sql<boolean>`exists(select 1 from ${projectBot} pb where pb.project_id=${project.id} and pb.bot_id=${actingBot.id} and pb.computer_granted)`.mapWith(
						Boolean,
					),
				botDeleting: botRemovalStarted(actingBot.id),
				botInProject: sql<boolean>`exists (
					select 1 from ${projectBot}
					where ${projectBot.projectId} = ${project.id} and ${projectBot.botId} = ${botId}
				)`.mapWith(Boolean),
			})
			.from(project)
			.innerJoin(
				workspace,
				and(eq(workspace.id, project.workspaceId), eq(workspace.deleting, false)),
			)
			.leftJoin(defaultOfBot, eq(defaultOfBot.id, project.defaultOfBotId))
			.leftJoin(
				membership,
				and(
					eq(membership.workspaceId, project.workspaceId),
					eq(membership.leaving, false),
					eq(membership.userId, sql`${memberId}`),
				),
			)
			.leftJoin(
				projectMember,
				and(eq(projectMember.projectId, project.id), eq(projectMember.memberId, sql`${memberId}`)),
			)
			.leftJoin(actingBot, eq(actingBot.id, sql`${botId}`))
			.where(where)
			.$dynamic();
		const rows = yield* limit === undefined ? selected : selected.limit(limit);
		return rows.map(
			(row): ReachFacts => ({
				project: {
					id: row.id,
					name: row.name,
					workspace: row.workspace,
					visibility: row.visibility,
					personalMemberId: row.personalMemberId,
					defaultOf:
						row.defaultOfId && row.defaultOfVisibility
							? {
									id: row.defaultOfId,
									deleted: row.defaultOfDeleted ?? false,
									visibility: row.defaultOfVisibility,
									createdById: row.defaultOfCreatedBy,
									assistantOf: row.defaultOfAssistantOf,
									privateMemberId: row.defaultOfHasMember ? memberId : null,
								}
							: null,
				},
				member: memberId
					? {
							actor: { memberId, workspaceRole: row.role ?? undefined },
							projectRole: row.projectRole,
						}
					: undefined,
				bot:
					botId && row.botWorkspace && row.botVisibility
						? {
								id: botId,
								workspace: row.botWorkspace,
								inProject: row.botInProject,
								visibility: row.botVisibility,
								createdById: row.botCreatedBy,
								usesComputer: row.botUsesComputer ?? false,
								deleting: row.botDeleting,
							}
						: undefined,
			}),
		);
	});

/** `memberId`'s role in `workspaceId`, or `undefined` when they aren't in it. */
export const roleIn = (db: Executor, workspaceId: string, memberId: string) =>
	Effect.gen(function* () {
		if (!isUuid(workspaceId) || !isUuid(memberId)) return undefined;
		const [row] = yield* db
			.select({ role: membership.role })
			.from(membership)
			.where(
				and(
					eq(membership.workspaceId, workspaceId),
					eq(membership.userId, memberId),
					eq(membership.leaving, false),
				),
			)
			.limit(1);
		return row?.role;
	});

/** A bot as its managers and reachers are decided, with its workspace. */
export type BotRecord = BotFacts & {
	readonly managerId: string | null;
	readonly name: string;
	readonly model: string | null;
	readonly id: string;
	readonly workspace: string;
	readonly systemBot: boolean;
	readonly defaultProject: string | null;
	readonly deleting: boolean;
};

/** The bot `botId`, or `undefined` when there is none. */
export const botRecord = (db: Executor, botId: string, who?: { readonly member?: string }) =>
	isUuid(botId) ? findBotRecord(db, eq(bot.id, botId), who) : Effect.succeed(undefined);

export const findBotRecord = (
	db: Executor,
	where: SQL | undefined,
	who?: { readonly member?: string },
) =>
	Effect.gen(function* () {
		const memberId = who?.member && isUuid(who.member) ? who.member : null;
		const [row] = yield* db
			.select({
				id: bot.id,
				name: bot.name,
				model: bot.model,
				workspace: bot.workspaceId,
				visibility: bot.visibility,
				createdById: bot.createdById,
				assistantOf: bot.assistantOf,
				memberIds: who
					? sql<string>`'[]'`.mapWith((stored): string[] => JSON.parse(stored))
					: botMemberIds(bot.id),
				hasMember: memberId ? isBotMember(bot.id, memberId) : sql<boolean>`false`.mapWith(Boolean),
				manages: memberId ? isBotManager(bot.id, memberId) : sql<boolean>`false`.mapWith(Boolean),
				systemBotKey: bot.systemBotKey,
				defaultProject: project.id,
				deleting: project.deleting,
			})
			.from(bot)
			.innerJoin(workspace, and(eq(workspace.id, bot.workspaceId), eq(workspace.deleting, false)))
			.leftJoin(
				project,
				and(
					eq(project.defaultOfBotId, bot.id),
					// A draft's only source is the creator's private work. Its legacy project must stay empty.
					sql`case when ${bot.visibility} = 'draft'
            then ${project.personalMemberId} = ${bot.createdById}
            else ${project.personalMemberId} is null end`,
					eq(project.workspaceId, bot.workspaceId),
				),
			)
			.where(and(where, eq(bot.deleted, false)))
			.limit(1);
		if (!row) return undefined;
		const record: BotRecord = {
			id: row.id,
			deleted: false,
			name: row.name,
			model: row.model,
			managerId: row.manages ? memberId : null,
			workspace: row.workspace,
			visibility: row.visibility,
			createdById: row.createdById,
			assistantOf: row.assistantOf,
			...(who
				? { privateMemberId: row.hasMember ? memberId : null }
				: { memberIds: row.memberIds }),
			systemBot: row.systemBotKey !== null,
			defaultProject: row.defaultProject,
			deleting: row.deleting ?? false,
		};
		return record;
	});

/** The default bot is always selected from this list. */
export const projectHasBot = (db: Executor, projectId: string, botId: string) =>
	Effect.gen(function* () {
		if (!isUuid(projectId) || !isUuid(botId)) return false;
		const [row] = yield* db
			.select({ id: projectBot.botId })
			.from(projectBot)
			.where(and(eq(projectBot.projectId, projectId), eq(projectBot.botId, botId)));
		return row !== undefined;
	});

/** Whether `place`'s member reaches the project: as `project.read` decides, by role and place. */
export function memberReaches(place: MemberPlace | undefined, project: ProjectAccess): boolean {
	return place !== undefined && mayInProjectAs(place, project, "project.read");
}

/** Whether `place`'s member may take `permission` in the project, by the grant tables. */
export function mayInProjectAs(
	place: MemberPlace,
	project: Pick<ProjectFacts, "defaultOf" | "personalMemberId">,
	permission: ProjectPermission,
): boolean {
	return mayInProject(place.actor, permission, {
		projectRole: place.projectRole,
		defaultOf: project.defaultOf,
		personalMemberId: project.personalMemberId,
	});
}

/**
 * Whether the bot reaches the project: one it is in, and its own
 * default project. A personal bot reaches what its creator reaches, so only
 * acting for them.
 */
function botReaches(
	place: BotPlace | undefined,
	project: ProjectFacts,
	asker: MemberPlace | undefined,
): boolean {
	if (!place || place.deleting || place.workspace !== project.workspace) return false;
	if (project.personalMemberId && project.defaultOf?.id !== place.id) return false;
	if (place.visibility === "personal") {
		const creator = personalBotCreator(place);
		return creator !== null && creator === asker?.actor.memberId && memberReaches(asker, project);
	}
	return project.defaultOf?.id === place.id || place.inProject;
}

/** The original bot project keeps its own permissions until history migration. */
export function managesLegacyBotProject(actor: Actor, bot: BotFacts): boolean {
	return (
		(bot.visibility !== "personal" || bot.createdById === actor.memberId) &&
		mayOnBot(actor, "project.chats.manage", bot)
	);
}

/** Project Managers manage shared resources. Members manage their own direct work. */
export function managesProject(
	place: MemberPlace,
	project: Pick<ProjectFacts, "defaultOf" | "personalMemberId">,
): boolean {
	if (project.defaultOf?.deleted) return false;
	if (project.personalMemberId !== null) return mayInProjectAs(place, project, "computer.manage");
	return project.defaultOf
		? managesLegacyBotProject(place.actor, project.defaultOf)
		: mayInProjectAs(place, project, "project.update");
}

/** Whether `actor` is one of the workspace's administrators: its owner or an admin. */
export function administers(actor: Actor): boolean {
	return administersWorkspace(actor.workspaceRole);
}

/** Whether `actor` may see and talk to the bot. Nobody reaches a system bot. */
export function memberReachesBot(
	actor: Actor,
	bot: BotFacts & { readonly systemBot: boolean },
): boolean {
	return !bot.systemBot && !bot.deleted && reachesBot(actor, bot);
}

/** Only Personal bots allow administrators to disable connectors or automations. */
export function restrictsBot(
	actor: Actor,
	bot: Pick<BotFacts, "visibility" | "deleted"> & { readonly systemBot: boolean },
): boolean {
	return administers(actor) && !bot.systemBot && !bot.deleted && bot.visibility === "personal";
}

/** The actor `memberId` is, with `role` in the workspace. */
export function actorOf(memberId: string, role: WorkspaceRole | undefined): Actor {
	return { memberId, workspaceRole: role };
}

/** Only the member's own session carries workspace administration rights into bot and workspace settings. */
export function workspaceActor(principal: Principal, actor: Actor): Actor {
	return principal._tag !== "UserSession" && administers(actor)
		? actorOf(actor.memberId, "editor")
		: actor;
}

/**
 * Whose permissions a principal has where it reaches, which the permissions
 * proved from a reach are decided from.
 *
 * - `member`: a member signed in, with their role and place.
 * - `asker`: a bot acting for its asker, within its bounds, with the asker's
 *   role and place.
 * - `run`: a bot in an automation's run, which may do what its bot reaches
 *   there but manage nothing.
 * - `webhook` and `systemWork`: what signed the call, or the stored work,
 *   which reach only what they name and hold no permission there.
 */
export type ReachedAs =
	| { readonly kind: "member"; readonly place: MemberPlace }
	| {
			readonly kind: "asker";
			readonly place: MemberPlace;
			readonly bot: string;
			readonly turn: string;
			readonly bounds: TurnBounds;
	  }
	| { readonly kind: "run"; readonly bot: string; readonly turn: string }
	| { readonly kind: "webhook" }
	| { readonly kind: "systemWork" };

/** Whether a principal reaches a project or a chat in it, and as whom. */
type ReachDecision =
	| { readonly kind: "reaches"; readonly as: ReachedAs }
	| { readonly kind: "hidden" }
	| { readonly kind: "botCannotReach" };

const hidden: ReachDecision = { kind: "hidden" };

/**
 * Whether `principal` reaches the project `facts` describe, or `chat` in it:
 * bounds first, then the asker, then the bot, so anything outside a turn's
 * bounds is hidden whatever its asker reaches, and the bot falling short
 * arises only inside them. Every principal must be of the project's workspace.
 */
export function decideReach(
	principal: Principal,
	place: ReachFacts,
	chat: string | undefined,
	via?: "byProjectAccess",
): ReachDecision {
	const { project, member } = place;
	switch (principal._tag) {
		case "UserSession":
			return member && memberReaches(member, project)
				? { kind: "reaches", as: { kind: "member", place: member } }
				: hidden;
		case "BotForAsker": {
			// Only tools that prove approval for the specific action can use a private run's grants.
			const { bounds } = principal;
			if (bounds.kind === "privateRun" && project.id !== bounds.project && !via) return hidden;
			const reach = decideTurnProjectReach(principal, place);
			if (!member || reach === "hidden") return hidden;
			if (reach === "botCannotReach") return { kind: reach };
			return {
				kind: "reaches",
				as: {
					kind: "asker",
					// A bot's own resources follow bot permissions. Other projects keep their own grants.
					place: project.defaultOf
						? { ...member, actor: workspaceActor(principal, member.actor) }
						: member,
					bot: principal.bot,
					turn: principal.turn,
					bounds: principal.bounds,
				},
			};
		}
		case "AutomationRun": {
			const reach = decideTurnProjectReach(principal, place);
			if (reach !== "reaches") return { kind: reach };
			return { kind: "reaches", as: { kind: "run", bot: principal.bot, turn: principal.turn } };
		}
		case "WebhookCall":
			return hidden;
		case "SystemWork":
			return principal.workspace === project.workspace &&
				principal.work.kind === "compaction" &&
				principal.work.chat === chat
				? { kind: "reaches", as: { kind: "systemWork" } }
				: hidden;
	}
}

export function botAtAdmission(principal: Principal, record: BotRecord): BotRecord | undefined {
	if (
		principal._tag !== "BotForAsker" ||
		!principal.admission ||
		principal.workspace !== record.workspace
	)
		return record;
	if (!record.defaultProject) return undefined;
	const saved = principal.admission.projects[record.defaultProject]?.project.defaultOf;
	return saved?.id === record.id ? record : undefined;
}

function decideTurnProjectReach(
	principal: BotPrincipal,
	{ project, bot, member }: ReachFacts,
): ReachDecision["kind"] {
	if (principal.workspace !== project.workspace) return "hidden";
	if (principal._tag === "BotForAsker" && !memberReaches(member, project)) return "hidden";
	const admitted = admittedProjectReach(principal, project.id);
	if (admitted !== undefined && admitted !== "reaches") return admitted;
	if (principal.bounds.project !== project.id) {
		if (principal.bounds.kind === "chat") return "hidden";
		// Private work can use the asker's project membership, never another bot's private work.
		return !project.defaultOf && bot && !bot.deleting ? "reaches" : "hidden";
	}
	return botReaches(bot, project, principal._tag === "BotForAsker" ? member : undefined)
		? "reaches"
		: "botCannotReach";
}

export function admittedProjectReach(
	principal: BotPrincipal,
	projectId: string,
): ReachDecision["kind"] | undefined {
	if (!principal.admission) return undefined;
	if (principal.bounds.kind === "chat" && principal.bounds.project !== projectId) return "hidden";
	const admitted = principal.admission.projects[projectId];
	if (!admitted || (principal._tag === "BotForAsker" && !admitted.memberReaches)) return "hidden";
	return admitted.botReaches ? "reaches" : "botCannotReach";
}

export const captureTurnAdmission = (db: Executor, facts: TurnFacts) =>
	Effect.gen(function* () {
		const asker = askerOf(facts);
		if (
			!facts.project ||
			(asker === undefined && (facts.askedBy.kind !== "automation" || !facts.run))
		)
			return null;
		const who = { member: asker, bot: facts.bot };
		const home = yield* reachFacts(db, facts.project, who);
		if (!home || !botReaches(home.bot, home.project, home.member)) return null;
		if (asker !== undefined && !memberReaches(home.member, home.project)) return null;

		const memberBounds = hasMemberBounds(facts, asker);
		const privateRun = facts.privateRunMember === asker ? facts.run : null;
		const placedBots = memberBounds
			? []
			: yield* db
					.select({ id: projectBot.botId })
					.from(projectBot)
					.where(eq(projectBot.projectId, facts.project));
		const chatProjectBotIds = memberBounds
			? []
			: [...new Set([facts.bot, ...placedBots.map(({ id }) => id)])];

		// Grants can shrink while a run is parked. A new project grant only applies to new turns.
		const otherProjects = privateRun
			? and(
					isNull(project.defaultOfBotId),
					sql`exists (select 1 from ${automation}
					where ${automation.id} = ${privateRun.automation}
						and ${automation.projectId} = ${facts.project} and ${automation.deletedAt} is null
						and exists (select 1 from json_each(${automation.projectAccess}, '$.projects') where key = ${outerColumn(project.id)}))`,
				)
			: memberBounds
				? undefined
				: among(project.defaultOfBotId, chatProjectBotIds);
		const places =
			asker === undefined
				? []
				: yield* reachFactsWhere(
						db,
						and(
							eq(project.workspaceId, facts.workspace),
							eq(project.deleting, false),
							ne(project.id, facts.project),
							isNull(project.personalMemberId),
							reachesProjectFor(project.id, asker),
							otherProjects,
						),
						who,
					);
		const briefRecipients =
			facts.inOwnChats &&
			!memberBounds &&
			facts.askedBy.kind === "member" &&
			canWriteBrief(facts.reason)
				? yield* db
						.select({ id: project.defaultOfBotId })
						.from(project)
						.where(
							and(
								eq(project.workspaceId, facts.workspace),
								eq(project.deleting, false),
								isNotNull(project.defaultOfBotId),
								isNull(project.personalMemberId),
								notInArray(project.defaultOfBotId, chatProjectBotIds),
								reachesProjectFor(project.id, facts.askedBy.member),
							),
						)
				: [];
		const admission: StoredTurnAdmission = {
			...((memberBounds || privateRun) && { botRevision: facts.botRevision }),
			chatProjectBotIds,
			projects: Object.fromEntries(
				[home, ...places].map(({ project, member, bot }) => [
					project.id,
					{
						project: { defaultOf: project.defaultOf },
						memberReaches: memberReaches(member, project),
						botReaches:
							((memberBounds || !!privateRun) && !project.defaultOf) ||
							botReaches(bot, project, member),
					},
				]),
			),
		};
		return {
			admission,
			briefRecipientBotIds: briefRecipients.flatMap(({ id }) => (id === null ? [] : [id])),
		};
	});

/** The member and bot a principal stands for, whose places a reach query loads. */
export function whoActs(principal: Principal): { readonly member?: string; readonly bot?: string } {
	switch (principal._tag) {
		case "UserSession":
			return { member: principal.userId };
		case "BotForAsker":
			return { member: principal.asker, bot: principal.bot };
		case "AutomationRun":
			return { bot: principal.bot };
		default:
			return {};
	}
}

/**
 * The member whose permissions apply where a principal reaches, if any: a
 * member signed in, or a bot's asker. A run, a webhook and system work act for
 * no member.
 */
export function memberActing(as: ReachedAs): MemberPlace | undefined {
	return as.kind === "member" || (as.kind === "asker" && as.bounds.kind !== "privateRun")
		? as.place
		: undefined;
}

/** A bot stops when cleanup starts and stays stopped after its history reopens. */
export const botRemovalStarted = (botId: SQLWrapper) =>
	sql<boolean>`(exists (select 1 from ${bot} as removed_bot where removed_bot.id = ${outerColumn(botId)} and removed_bot.deleted) or exists (
		select 1 from ${project} as removing_bot_project
		where removing_bot_project.default_of_bot_id = ${outerColumn(botId)}
			and removing_bot_project.deleting
	))`.mapWith(Boolean);

/** Workspace Settings lists ordinary projects, never a bot's own project or private work. */
export const projectForWorkspaceSettings = (workspaceId: string) =>
	and(
		eq(project.workspaceId, workspaceId),
		isNull(project.defaultOfBotId),
		eq(project.deleting, false),
	);

/** Only live, member-facing bots appear in Workspace Settings. */
export const botForWorkspaceSettings = (workspaceId: string) =>
	and(eq(bot.workspaceId, workspaceId), isNull(bot.systemBotKey), not(botRemovalStarted(bot.id)));

/**
 * The places of the turn's asker and bot in its chat's project, while both can
 * still use its chat; undefined once either can't.
 */
export const turnChatPlace = (db: Executor, facts: TurnFacts) =>
	Effect.gen(function* () {
		if (!facts.project) return undefined;
		const asker = askerOf(facts);
		if (asker === undefined && (facts.askedBy.kind !== "automation" || !facts.run))
			return undefined;
		const place = yield* reachFacts(db, facts.project, {
			...(asker && { member: asker }),
			bot: facts.bot,
		});
		if (!place) return undefined;
		if (asker !== undefined && !memberReaches(place.member, place.project)) return undefined;
		return botReaches(place.bot, place.project, place.member) ? place : undefined;
	});
