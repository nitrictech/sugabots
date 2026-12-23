import { Schema } from "effect";
import { uuidOrStringSchema, uuidSchema } from "./uuid.ts";

/** A project and a bot can have the same id. Their pins share a single order. */
export const workspacePinSchema = Schema.Struct({
	kind: Schema.Literals(["project", "bot"]),
	id: uuidSchema,
});
export type WorkspacePin = typeof workspacePinSchema.Type;

/**
 * Move one existing pin in a list sorted by position. A null destination means
 * the end. Ignore stale moves when another session already removed either pin.
 * Returns whether the list changed.
 */
export function movePinBefore<T>(
	items: T[],
	pin: WorkspacePin,
	before: WorkspacePin | null,
	pinOf: (item: T) => WorkspacePin,
): boolean {
	const indexOf = (target: WorkspacePin) =>
		items.findIndex((item) => {
			const current = pinOf(item);
			return current.kind === target.kind && current.id === target.id;
		});
	const from = indexOf(pin);
	const gap = before ? indexOf(before) : items.length;
	const moved = items[from];
	if (moved === undefined || gap < 0 || from === gap || from + 1 === gap) return false;
	items.splice(from, 1);
	items.splice(from < gap ? gap - 1 : gap, 0, moved);
	return true;
}

// Memberships and invitations already store the Member role as "editor".
const memberRole = Schema.Literal("member").transform("editor");
export const assignableWorkspaceRoleSchema = Schema.Union([Schema.Literal("admin"), memberRole]);
export const workspaceRoleSchema = Schema.Union([
	Schema.Literals(["owner", "viewer"]),
	assignableWorkspaceRoleSchema,
]);

export const workspaceRoleName = Schema.encodeSync(workspaceRoleSchema);

export type AssignableWorkspaceRole = typeof assignableWorkspaceRoleSchema.Type;
export type WorkspaceRole = typeof workspaceRoleSchema.Type;

/** Only existing memberships and closed invitations can still have the Viewer role. */
export const ASSIGNABLE_WORKSPACE_ROLES = [
	"admin",
	"editor",
] as const satisfies readonly AssignableWorkspaceRole[];
export const WORKSPACE_ROLES = [
	"owner",
	...ASSIGNABLE_WORKSPACE_ROLES,
	"viewer",
] as const satisfies readonly WorkspaceRole[];

export const canReceiveOwnership = Schema.is(assignableWorkspaceRoleSchema);

/** Workspace administration alone grants no project role. */
export const ADMINISTERING_WORKSPACE_ROLES = [
	"owner",
	"admin",
] as const satisfies readonly WorkspaceRole[];

export function administersWorkspace(role: WorkspaceRole | undefined): boolean {
	return (
		role !== undefined && (ADMINISTERING_WORKSPACE_ROLES as readonly WorkspaceRole[]).includes(role)
	);
}

/** Only full workspace members can manage projects and Shared bots. */
export function canBeManager(role: WorkspaceRole): boolean {
	return role === "owner" || role === "admin" || role === "editor";
}

export const workspaceIdOrSlugSchema = uuidOrStringSchema.check(Schema.isMinLength(1));

const WORKSPACE_ROLE_LABELS: Record<WorkspaceRole, string> = {
	owner: "Owner",
	admin: "Admin",
	editor: "Member",
	viewer: "Viewer (legacy)",
};

/** Bot and project management are assigned separately from workspace roles. */
const WORKSPACE_ROLE_DESCRIPTIONS: Record<WorkspaceRole, string> = {
	owner: "Administers the workspace, decides who else does, and can hand it on.",
	admin: "Manages workspace settings, providers and membership.",
	editor: "Creates bots and projects and uses Shared bots.",
	viewer: "Keeps existing Viewer access. This role can no longer be assigned.",
};

export function workspaceRoleLabel(role: WorkspaceRole | undefined): string {
	return role ? WORKSPACE_ROLE_LABELS[role] : "No access";
}

/** One line saying what a role may do, shown wherever one is chosen. */
export function workspaceRoleDescription(role: WorkspaceRole): string {
	return WORKSPACE_ROLE_DESCRIPTIONS[role];
}

/**
 * What the caller may do in the workspace itself, already decided by the API.
 *
 * Answers about one project travel with it (`projectPermissionsSchema`), and
 * about one bot with it (`botPermissionsSchema`); these are the ones that
 * belong to neither. As there, the client draws from these and
 * the API still decides.
 */
const workspacePermissionsSchema = Schema.Struct({
	createProjects: Schema.Boolean,
	/** Make public and private bots. */
	createBots: Schema.Boolean,
	/** Make personal bots, which act with the caller's own permissions. */
	createPersonalBots: Schema.Boolean,
	/** Rename the workspace, change its address, and move it to another time zone. */
	updateWorkspace: Schema.Boolean,
	/** Configure the model and search providers the workspace runs on. */
	manageProviders: Schema.Boolean,
	/** Invite, remove and set the access of the members in the workspace. */
	manageMembers: Schema.Boolean,
	/** Choose the model Compaction runs on. */
	chooseSystemModel: Schema.Boolean,
	/** See what the workspace's models cost, and limit it. */
	manageUsage: Schema.Boolean,
	/** Make somebody an administrator or stop them being one, and remove an administrator. */
	manageAdmins: Schema.Boolean,
	/** Hand the workspace to another member in it, who becomes its owner. */
	handOverOwnership: Schema.Boolean,
	/** Delete the workspace and everything in it. */
	deleteWorkspace: Schema.Boolean,
});

export type WorkspacePermissions = typeof workspacePermissionsSchema.Type;

/**
 * What the caller may do in one workspace, so the web app can decide whether
 * to draw a control at all rather than let it fail. The role is here too,
 * because a settings screen says which one somebody holds.
 */
export const workspaceAccessSchema = Schema.Struct({
	/** Always present past `workspace.read`, which no role-less caller holds. */
	role: Schema.optional(workspaceRoleSchema),
	permissions: workspacePermissionsSchema,
});
export type WorkspaceAccess = typeof workspaceAccessSchema.Type;
