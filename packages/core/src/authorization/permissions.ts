import {
	administersWorkspace,
	type BotVisibility,
	canBeManager,
	PROJECT_ROLES,
	type ProjectRole,
	WORKSPACE_ROLES,
	type WorkspaceRole,
} from "@sugabots/contracts";

/**
 * What a member may do, as named actions rather than role comparisons.
 *
 * Application code asks "may this member do this here?", never "is this member
 * an admin?". Role names appear in the grant tables below, in role assignment
 * and in what is displayed — nowhere else. Adding a role later means adding a
 * grant table; it does not mean revisiting every handler.
 *
 * Three kinds of action, kept apart by their types so one cannot be asked
 * without the facts it needs:
 *
 * - **Workspace actions** concern the workspace itself, and are answered from
 *   the caller's role alone.
 * - **Project actions** apply to the project and its resources. A project
 *   role governs shared work. Only the member in a personal project can use it.
 * - **Bot actions** depend on the bot's visibility, creator and members
 *   and the caller's workspace role. They still govern older shared histories.
 *
 * Every permission here is asked for somewhere.
 *
 * Grants are additive and default to nothing: an unknown role, or a permission
 * no grant table mentions, allows nothing. There is no wildcard, so a
 * permission added below reaches a role only when that role's table names it.
 *
 * This module is pure. Loading the facts it takes is `access.ts`, and asking it
 * is `Authorization` and `Visibility`, and the provers' rules in
 * `proofs/facts.ts`. Who decides an approval is not here: it is the approver
 * rule in `proofs/approvers.ts`. What the API tells a member they may do is
 * decided by the provers' rules (`proofs/shown-permissions.ts`).
 */

/** An action addressed at a workspace. */
export type WorkspacePermission =
	/** Belong to the workspace: see its members, its Shared bots and Public projects, and its enabled models. */
	| "workspace.read"
	/** Rename the workspace, change its address, and move it to another time zone. */
	| "workspace.update"
	/** Configure the model and search providers the workspace runs on. */
	| "workspace.providers.manage"
	/** Invite, remove and set the access of the members in the workspace. */
	| "workspace.members.manage"
	/**
	 * Make somebody an administrator or stop them being one, and remove an
	 * administrator. Taken with `workspace.members.manage`, never instead of it.
	 */
	| "workspace.admins.manage"
	/** Hand the workspace to another member in it, who becomes its owner. */
	| "workspace.ownership.handOver"
	/** Delete the workspace and everything in it. */
	| "workspace.delete"
	/** Make a project. */
	| "project.create"
	/** Make a public or private bot. */
	| "bot.create"
	/** Make a personal bot, which acts with its creator's permissions. */
	| "bot.createPersonal";

/**
 * An action addressed at a project, or at something in it: its chats,
 * connectors, automations and computer. `project.read` is reach: holding it
 * is being in the project, seeing its chats and automations' runs,
 * and taking part in them. Editing an automation is independent of managing
 * the project's connectors and computer.
 */
export type ProjectPermission =
	| ProjectResourcePermission
	| "project.read"
	/**
	 * Edit or delete files and have bots make write/delete tool calls or work on
	 * the computer. Resolving a shared chat only needs project membership.
	 */
	| "project.change"
	/** Change its name, address, colour, description, visibility and default bot. */
	| "project.update"
	| "project.delete"
	/** Manage its chats. */
	| "project.chats.manage"
	/** Stop another member's reply without redirecting it or approving its calls. */
	| "project.replies.interrupt"
	/** Add a Contributor or a bot to a Public project. */
	| "project.add"
	/** Manage project membership, roles and bots. */
	| "project.members.manage"
	/** Leave the project if another Manager will remain. */
	| "project.leave";

/** An action on a project's connectors, automations or computer. */
type ProjectResourcePermission =
	/** See the connectors and their settings. */
	| "connector.read"
	/** See the automations as defined, without what their runs said. */
	| "automation.read"
	| "automation.manage"
	| "automation.run"
	/** See what the automations' runs did and said. */
	| "automation.history.read"
	/** See how the computer stands. */
	| "computer.read"
	/** Decide what the computer may reach, reset and upgrade it. */
	| "computer.manage"
	/** Watch and control the computer's desktop. */
	| "computer.desktop.use";

/** Access to work held in an original bot-wide project, pending history migration. */
export type BotPermission =
	| Exclude<ProjectResourcePermission, "computer.read">
	| "bot.read"
	/** Change what is in its default project, as `project.change` does in a project members made. */
	| "bot.use"
	/** See the bot's settings and the state of its computer. */
	| "bot.settings.read"
	| "project.chats.manage";

/**
 * The caller.
 *
 * `workspaceRole` is `undefined` for somebody outside the workspace holding the
 * resource, which grants nothing at all — the workspace boundary is checked
 * here rather than being left to each caller.
 */
export interface Actor {
	memberId: string;
	workspaceRole: WorkspaceRole | undefined;
}

/** What a decision about a project needs to know about it. */
export interface ProjectFacts {
	/** Null for nonmembers and bots' default projects. */
	projectRole: ProjectRole | null;
	/** Only this member may use the personal project, even if the bot is shared. */
	personalMemberId: string | null;
	defaultOf: BotFacts | null;
}

/** What a decision about a bot needs to know about it. */
export type BotFacts = {
	deleted: boolean;
	visibility: BotVisibility;
	createdById: string | null;
	/**
	 * On a Personal Assistant: the member it is for, who made it. Null for any
	 * other bot. Whose it is, as for any bot, is `createdById`'s to say.
	 */
	assistantOf: string | null;
} & ({ readonly privateMemberId: string | null } | { readonly memberIds: readonly string[] });

const ADMINISTRATOR_WORKSPACE_GRANTS: readonly WorkspacePermission[] = [
	"workspace.read",
	"workspace.update",
	"workspace.providers.manage",
	"workspace.members.manage",
	"project.create",
	"bot.create",
	"bot.createPersonal",
];

const WORKSPACE_GRANTS: Record<WorkspaceRole, ReadonlySet<WorkspacePermission>> = {
	owner: new Set<WorkspacePermission>([
		...ADMINISTRATOR_WORKSPACE_GRANTS,
		"workspace.admins.manage",
		"workspace.ownership.handOver",
		"workspace.delete",
	]),
	admin: new Set<WorkspacePermission>(ADMINISTRATOR_WORKSPACE_GRANTS),
	editor: new Set<WorkspacePermission>([
		"workspace.read",
		"project.create",
		"bot.create",
		"bot.createPersonal",
	]),
	viewer: new Set<WorkspacePermission>(["workspace.read", "bot.createPersonal"]),
};

/** Only existing Viewers can hold this role. */
const VIEWER_GRANTS: readonly ProjectPermission[] = [
	"project.read",
	"project.leave",
	"connector.read",
	"automation.read",
	"automation.history.read",
	"computer.read",
];

const CONTRIBUTOR_GRANTS: readonly ProjectPermission[] = [
	...VIEWER_GRANTS,
	"project.change",
	"project.add",
	"project.replies.interrupt",
	"automation.manage",
	"automation.run",
	"computer.desktop.use",
];

const PROJECT_GRANTS: Record<ProjectRole, ReadonlySet<ProjectPermission>> = {
	contributor: new Set(CONTRIBUTOR_GRANTS),
	manager: new Set<ProjectPermission>([
		...CONTRIBUTOR_GRANTS,
		"project.update",
		"project.delete",
		"project.chats.manage",
		"project.members.manage",
		"computer.manage",
	]),
};

/**
 * A personal project belongs only to the member using the bot. The older
 * shared project still uses bot permissions until its history is migrated.
 * Neither kind supports membership changes or project administration.
 */
const DEFAULT_PROJECT_GRANTS: Partial<Record<ProjectPermission, BotPermission>> = {
	"project.read": "bot.read",
	"project.change": "bot.use",
	"project.chats.manage": "project.chats.manage",
	"connector.read": "connector.read",
	"automation.read": "automation.read",
	"automation.manage": "automation.manage",
	"automation.run": "automation.run",
	"automation.history.read": "automation.history.read",
	"computer.read": "bot.settings.read",
	"computer.manage": "computer.manage",
	"computer.desktop.use": "computer.desktop.use",
};

/**
 * The actions in a default project that its bot's managers take whether or
 * not they reach the bot, as they manage what a personal bot holds without
 * seeing its chats. The rest take reach as well.
 */
const RESOURCES_OF_DEFAULT_PROJECTS: ReadonlySet<ProjectPermission> = new Set<ProjectPermission>([
	"connector.read",
	"automation.read",
	"automation.manage",
	"computer.read",
	"computer.manage",
]);

/** What anyone who reaches a bot may do with it. */
const BOT_TALKER_GRANTS = new Set<BotPermission>([
	"bot.read",
	"bot.use",
	"bot.settings.read",
	"connector.read",
	"automation.read",
	"automation.history.read",
	"automation.run",
	"computer.desktop.use",
]);

/** What a viewer who reaches a bot may do with it: read, and take part in its chats. */
const BOT_VIEWER_GRANTS = new Set<BotPermission>([
	"bot.read",
	"bot.settings.read",
	"connector.read",
	"automation.read",
	"automation.history.read",
]);

const botTalkerGrants = (role: WorkspaceRole) =>
	role === "viewer" ? BOT_VIEWER_GRANTS : BOT_TALKER_GRANTS;

/** Permissions on the original bot project until its history is migrated. */
const LEGACY_MANAGER_GRANTS = new Set<BotPermission>([
	"bot.settings.read",
	"connector.read",
	"automation.read",
	"project.chats.manage",
	"automation.manage",
	"computer.manage",
]);

/** Whether the caller may take a workspace-addressed action. */
export function mayInWorkspace(actor: Actor, permission: WorkspacePermission): boolean {
	if (!actor.workspaceRole) return false;
	return WORKSPACE_GRANTS[actor.workspaceRole].has(permission);
}

/**
 * The project and workspace role must come from the same workspace.
 * Bot management never grants access to another member's personal project.
 */
export function mayInProject(
	actor: Actor,
	permission: ProjectPermission,
	project: ProjectFacts,
): boolean {
	if (!actor.workspaceRole) return false;
	if (project.defaultOf) {
		const onBot = DEFAULT_PROJECT_GRANTS[permission];
		// Keep history, settings and chat management.
		if (
			project.defaultOf.deleted &&
			onBot &&
			!BOT_VIEWER_GRANTS.has(onBot) &&
			onBot !== "project.chats.manage"
		)
			return false;
		if (project.personalMemberId !== null) {
			return (
				actor.memberId === project.personalMemberId &&
				reachesBot(actor, project.defaultOf) &&
				onBot !== undefined &&
				(roleOnBot(actor, project.defaultOf) !== "viewer" || BOT_VIEWER_GRANTS.has(onBot))
			);
		}
		// Work begun on a draft must stay in the creator’s personal project after publication.
		if (project.defaultOf.visibility === "draft") return false;
		return (
			onBot !== undefined &&
			(RESOURCES_OF_DEFAULT_PROJECTS.has(permission) || reachesBot(actor, project.defaultOf)) &&
			mayOnBot(actor, onBot, project.defaultOf)
		);
	}
	return mayInSharedProject(actor.workspaceRole, project.projectRole, permission);
}

/** Guest is a planned role. Only the policy can name it until memberships support it. */
export function mayInSharedProject(
	workspaceRole: WorkspaceRole | "guest",
	projectRole: ProjectRole | null,
	permission: ProjectPermission,
): boolean {
	if (projectRole === null) return false;
	if (workspaceRole === "viewer") return VIEWER_GRANTS.includes(permission);
	if (workspaceRole === "guest") {
		return (
			projectRole === "contributor" &&
			(permission === "project.read" ||
				permission === "automation.read" ||
				permission === "automation.history.read" ||
				permission === "automation.run" ||
				permission === "project.replies.interrupt")
		);
	}
	return PROJECT_GRANTS[projectRole].has(permission);
}

/**
 * The member a personal bot is for: its creator, the only one who reaches it
 * and whose permissions it acts with.
 * Null for a public bot, and for a personal bot whose creator's account is
 * gone, which nobody reaches.
 */
export function personalBotCreator(
	bot: Pick<BotFacts, "visibility" | "createdById">,
): string | null {
	return bot.visibility === "personal" ? bot.createdById : null;
}

/**
 * Shared bots are available workspace-wide. Restricted bots keep their
 * existing audience. Project membership alone never grants direct access.
 */
export function reachesBot(actor: Actor, bot: BotFacts): boolean {
	if (!actor.workspaceRole) return false;
	switch (bot.visibility) {
		case "public":
			return true;
		case "private":
			return "privateMemberId" in bot
				? bot.privateMemberId === actor.memberId
				: bot.memberIds.includes(actor.memberId);
		case "draft":
		case "personal":
			return bot.createdById === actor.memberId;
	}
}

/** Managing configuration never grants access to a bot's existing work. */
export function managesBot(actor: Actor, bot: BotFacts & { managerId: string | null }): boolean {
	const role = roleOnBot(actor, bot);
	if (bot.deleted || !role || !canBeManager(role)) return false;
	if (bot.visibility === "public") return bot.managerId === actor.memberId;
	if (bot.visibility === "personal" || bot.visibility === "draft")
		return bot.createdById === actor.memberId;
	return (
		reachesBot(actor, bot) && (bot.createdById === actor.memberId || administersWorkspace(role))
	);
}

/** Keep legacy resource permissions independent of new Manager appointments. */
export function mayOnBot(actor: Actor, permission: BotPermission, bot: BotFacts): boolean {
	const role = roleOnBot(actor, bot);
	if (!role) return false;
	const reaches = reachesBot(actor, bot);
	if (!reaches && bot.visibility !== "personal") return false;
	const manages =
		role !== "viewer" && (administersWorkspace(role) || bot.createdById === actor.memberId);
	if (manages && LEGACY_MANAGER_GRANTS.has(permission)) return true;
	return reaches && botTalkerGrants(role).has(permission);
}

/** A legacy Viewer has Member permissions on their own Personal Assistant only. */
function roleOnBot(actor: Actor, bot: BotFacts): WorkspaceRole | undefined {
	const ownPersonalBot = personalBotCreator(bot) === actor.memberId;
	return ownPersonalBot && actor.workspaceRole === "viewer" ? "editor" : actor.workspaceRole;
}

/** The roles holding a workspace permission. */
export function rolesGrantedInWorkspace(permission: WorkspacePermission): WorkspaceRole[] {
	return WORKSPACE_ROLES.filter((role) => WORKSPACE_GRANTS[role].has(permission));
}

/**
 * The roles holding a project permission in the projects members made that
 * they are members of, for the queries that filter by the stored role rather
 * than asking about one caller. The equivalent single-resource answer is
 * `mayInProject`, which also decides for a bot's default project.
 */
export function rolesGrantedInProject(permission: ProjectPermission): ProjectRole[] {
	return PROJECT_ROLES.filter((role) => PROJECT_GRANTS[role].has(permission));
}
