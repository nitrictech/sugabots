import { Schema, Struct } from "effect";
import { emailSchema } from "./email.ts";
import { isoTimestampSchema } from "./timestamps.ts";
import { uuidSchema } from "./uuid.ts";

/**
 * Workspace members join projects as Managers or Contributors. Bots are listed separately.
 * Public projects can be found before joining. Reading the work in either a
 * Public or Private project requires membership. A personal project belongs
 * only to the member who opened it with that bot.
 */

export const PROJECT_ROLES = ["manager", "contributor"] as const;
export const projectRoleSchema = Schema.Literals(PROJECT_ROLES);
export type ProjectRole = typeof projectRoleSchema.Type;

export const projectAccessChoiceSchema = Schema.Literals(["allow", "ask", "deny"]);
export type ProjectAccessChoice = typeof projectAccessChoiceSchema.Type;

/** One member’s choices for direct chats with a bot or for one private automation. Omitted actions follow the default. */
export const directChatAccessSchema = Schema.Struct({
	botRevision: Schema.Int,
	/** Prevent a stale dialog from restoring access revoked in another session. */
	version: Schema.Int,
	default: projectAccessChoiceSchema,
	projects: Schema.Record(
		uuidSchema,
		Schema.Struct({
			read: Schema.optional(projectAccessChoiceSchema),
			change: Schema.optional(projectAccessChoiceSchema),
		}),
	),
});
export type DirectChatAccess = typeof directChatAccessSchema.Type;

const ID_SHAPED = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const slugSchema = Schema.String.check(
	Schema.isMinLength(1),
	Schema.isMaxLength(48),
	Schema.isPattern(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, {
		message: "Lower case letters, numbers and single hyphens",
	}),
);

/**
 * The stable address for a project, as it appears in a URL: a slug not shaped
 * like an id.
 *
 * It is unique within a workspace rather than across the server: two
 * workspaces may both have a `general`, and neither should have to know about
 * the other.
 */
export const projectSlugSchema = slugSchema.check(
	// An address takes an id or a slug in the same place, so a slug shaped like an id would be read as one.
	Schema.makeFilter((slug) => !ID_SHAPED.test(slug), { message: "Cannot be shaped like an id" }),
);

/**
 * The colours a project's tile can be, in the order a colour picker shows
 * them and new projects take them. Their own list rather than the bots' colours:
 * a tile fills its whole square, so its hues are spread evenly round the
 * wheel where the bots' have two blues an avatar can tell apart and a tile
 * cannot. Each names a tile palette; see `projectPalettes` in the web app's
 * `ProjectTile`.
 */
export const projectColors = [
	"green",
	"blue",
	"plum",
	"amber",
	"teal",
	"purple",
	"rose",
	"orange",
] as const;

const projectColorSchema = Schema.Literals(projectColors);

/** What a project is drawn in when it has no colour of its own stored. */
export const DEFAULT_PROJECT_COLOR = projectColors[0];

export type ProjectColor = typeof projectColorSchema.Type;

/**
 * The palette's first colour that the fewest of `taken` have, so a
 * workspace's projects go through every colour before any repeats. What a new project
 * is given when it names no colour, and what a form offers it first.
 */
export function leastUsedProjectColor(taken: readonly ProjectColor[]): ProjectColor {
	const uses = (color: ProjectColor) => taken.filter((one) => one === color).length;
	return projectColors.reduce((best, color) => (uses(color) < uses(best) ? color : best));
}

/**
 * What the caller may do in this project, already decided by the API.
 *
 * So a control nobody can use is not drawn at all: showing it and letting the
 * request fail teaches members that things here sometimes do not work. The API
 * remains the authority — these are answers it has given, not a check the
 * client performs.
 *
 * Every answer here accounts for the project's visibility and the caller's
 * membership as well as their role, so a client never has to pair one of these
 * with `visibility` or `isMember` to know whether to draw something.
 */
/**
 * What the member may do with what a project holds besides its members and
 * bots, the same on a project and on a bot, whose are its default
 * project's: its chats' history, settings, files, connectors, computer
 * and automations.
 */
export const resourcePermissionsSchema = Schema.Struct({
	/** Read its chats and what its automations' runs said, which managing them alone does not give. */
	readHistory: Schema.Boolean,
	/** Mark chats resolved for everyone and reopen them. */
	resolveChats: Schema.Boolean,
	/** Create and edit documents and decks in this project. */
	editFiles: Schema.Boolean,
	/** Open its settings: a bot's for whoever may change it, a project's for anyone in it. */
	openSettings: Schema.Boolean,
	/** Delete a project file or a private file retained after bot deletion. */
	deleteFiles: Schema.Boolean,
	/** Add, change, sign in and remove its connectors, its GitHub app among them. */
	manageConnectors: Schema.Boolean,
	/** Decide what its computer may reach, and reset and upgrade it. */
	manageComputer: Schema.Boolean,
	/** Watch and control its computer's desktop. */
	useDesktop: Schema.Boolean,
	/** Make, change and delete its automations, and rotate their webhook secrets. */
	manageAutomations: Schema.Boolean,
	/**
	 * Pause its automations: whoever manages them, and an admin on another
	 * member's personal bot, who may do nothing else with them.
	 */
	pauseAutomations: Schema.Boolean,
	/** Run its automations by hand. */
	runAutomations: Schema.Boolean,
});

export type ResourcePermissions = typeof resourcePermissionsSchema.Type;

export const projectPermissionsSchema = Schema.Struct({
	/** Change the project's name, address, color, description, visibility and default bot. */
	rename: Schema.Boolean,
	/** Add workspace members as Contributors or add bots to this project. */
	addMembersAndBots: Schema.Boolean,
	/** Switch a bot's own connectors on or off in this project. */
	manageBotConnectors: Schema.Boolean,
	/** Change roles and remove members. */
	manageMembers: Schema.Boolean,
	/** Remove bots from this project. */
	manageBots: Schema.Boolean,
	/** Leave the project. A sole Manager must appoint another Manager first. */
	leave: Schema.Boolean,
	/** Join it from the directory: a public project the member isn't in. */
	join: Schema.Boolean,
	/** Delete the project or one of its chats. */
	delete: Schema.Boolean,
	resources: resourcePermissionsSchema,
});

export type ProjectPermissions = typeof projectPermissionsSchema.Type;

/** Whether a project is listed in the directory for anyone to join, or invitation-only. */
const projectVisibilitySchema = Schema.Literals(["public", "private"]);
export type ProjectVisibility = typeof projectVisibilitySchema.Type;

export const projectSchema = Schema.Struct({
	id: uuidSchema,
	workspaceId: uuidSchema,
	name: Schema.String,
	slug: slugSchema,
	color: projectColorSchema,
	description: Schema.NullOr(Schema.String),
	visibility: projectVisibilitySchema,
	/** The project's default bot, if one is selected. Always null for a member who isn't in the project. */
	leadBotId: Schema.NullOr(uuidSchema),
	/** Whether the member asking is in it, rather than seeing it in the directory. */
	isMember: Schema.Boolean,
	/** Position among the requesting member's pinned projects and bots, when pinned. */
	pinPosition: Schema.optionalKey(Schema.Int),
	/**
	 * How many members are in it, as its members list counts them. Given in the
	 * workspace's list of projects, for a project whose members the member may list.
	 */
	memberCount: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
	/**
	 * How many bots are in it, as its bots list counts them. Given in the
	 * workspace's list of projects, for a project whose bots the member may list.
	 */
	botCount: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
	permissions: projectPermissionsSchema,
	createdAt: isoTimestampSchema,
});

export type Project = typeof projectSchema.Type;

export const PROJECT_NAME_MAX_LENGTH = 64;

/** How long a project's description may be. */
export const PROJECT_DESCRIPTION_MAX_LENGTH = 280;

export const newProjectSchema = Schema.Struct({
	name: Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(PROJECT_NAME_MAX_LENGTH)),
	/** Derived from the name when it is left out. */
	slug: Schema.optional(projectSlugSchema),
	/** The colour fewest of the workspace's projects have when it is left out. */
	color: Schema.optional(projectColorSchema),
	description: Schema.optional(
		Schema.NullOr(Schema.Trim.check(Schema.isMaxLength(PROJECT_DESCRIPTION_MAX_LENGTH))),
	),
	/** Public when left out. */
	visibility: Schema.optional(projectVisibilitySchema),
	/** Set the default bot. On creation this adds a Shared bot. On update it must already be listed. */
	leadBotId: Schema.optional(uuidSchema),
});

export type NewProject = typeof newProjectSchema.Type;

export const projectUpdateSchema = newProjectSchema.mapFields(Struct.map(Schema.optional));

export type ProjectUpdate = typeof projectUpdateSchema.Type;

/** A project member and their role in this project. */
export const projectMemberSchema = Schema.Struct({
	memberId: uuidSchema,
	name: Schema.String,
	email: emailSchema,
	image: Schema.NullOr(Schema.String),
	role: projectRoleSchema,
	/** Whether this member is eligible to become a Manager. */
	canBeManager: Schema.Boolean,
	/** False for the last Manager, who must stay until someone else can manage the project. */
	removable: Schema.Boolean,
});

export type ProjectMember = typeof projectMemberSchema.Type;

/** A Manager reviews only who would join and who asked. The chat stays out of the request. */
export const projectAccessRequestSchema = Schema.Struct({
	id: uuidSchema,
	projectId: uuidSchema,
	projectName: Schema.String,
	projectSlug: slugSchema,
	requestedBy: Schema.String,
	kind: Schema.Literals(["member", "bot"]),
	name: Schema.String,
	handle: Schema.String,
});
export type ProjectAccessRequest = typeof projectAccessRequestSchema.Type;

export const newProjectMemberSchema = Schema.Struct({
	memberId: uuidSchema,
});

/**
 * `Suga Team` becomes `suga-team`, and `Café` becomes `cafe`. Used for project
 * slugs, which the API derives when one is omitted, for workspace slugs on the
 * setup screen, and for handles.
 *
 * The trailing-hyphen strip turns twice on purpose: once before the length cap
 * and once after, because the cap can land mid-separator.
 */
export function slugify(name: string): string {
	return name
		.normalize("NFKD")
		.replace(/[\u0300-\u036f]/g, "")
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 48)
		.replace(/-+$/g, "");
}
