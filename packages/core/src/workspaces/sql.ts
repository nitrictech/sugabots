import type {
	AssignableWorkspaceRole,
	BotColor,
	BotEyes,
	BotShape,
	BotVisibility,
	DirectChatAccess,
	ProjectColor,
	ProjectRole,
	SystemBotKey,
	WorkspaceRole,
} from "@sugabots/contracts";
import {
	ASSIGNABLE_WORKSPACE_ROLES,
	DEFAULT_TIME_ZONE,
	PROJECT_ROLES,
	WORKSPACE_ROLES,
} from "@sugabots/contracts";
import { inArray, sql } from "drizzle-orm";
import {
	type AnyPgColumn,
	boolean,
	check,
	primaryKey as compositePrimaryKey,
	foreignKey,
	index,
	integer,
	jsonb,
	pgTable,
	text,
	timestamp,
	uniqueIndex,
	uuid,
} from "drizzle-orm/pg-core";
import { primaryKey, stamp, updatedStamp } from "../database/sql.ts";

/** Text with a check constraint rather than a Postgres enum, so adding a role needs no type migration. */
const workspaceRole = <Role extends WorkspaceRole = WorkspaceRole>(name: string) =>
	text(name).$type<Role>();

/** A server identity. Signing up creates a user before they belong to any workspace. */
export const user = pgTable(
	"user",
	{
		id: primaryKey(),
		name: text("name").notNull(),
		email: text("email").notNull(),
		emailVerified: boolean("email_verified").notNull().default(false),
		image: text("image"),
		/** Who sent the referral link this user signed up with. */
		referredBy: uuid("referred_by").references((): AnyPgColumn => user.id, {
			onDelete: "set null",
		}),
		/** The code in this user's referral link, made when they first ask for it and replaced when they reset it. */
		referralCode: text("referral_code"),
		createdAt: stamp("created_at"),
		updatedAt: updatedStamp("updated_at"),
	},
	(table) => [
		uniqueIndex("user_email_idx").on(table.email),
		uniqueIndex("user_referral_code_idx").on(table.referralCode),
		index("user_referred_by_idx").on(table.referredBy),
	],
);

/**
 * A signed-in client. `token` is the bearer token: the browser, Electron and
 * React Native all hold one of these and send it on every request.
 */
export const session = pgTable(
	"session",
	{
		id: primaryKey(),
		token: text("token").notNull(),
		userId: uuid("user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
		ipAddress: text("ip_address"),
		userAgent: text("user_agent"),
		createdAt: stamp("created_at"),
		updatedAt: updatedStamp("updated_at"),
	},
	(table) => [
		uniqueIndex("session_token_idx").on(table.token),
		index("session_user_id_idx").on(table.userId),
	],
);

/**
 * A sign-in method for a server user. One user can have multiple accounts.
 */
export const account = pgTable(
	"account",
	{
		id: primaryKey(),
		accountId: text("account_id").notNull(),
		providerId: text("provider_id").notNull(),
		userId: uuid("user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		password: text("password"),
		accessToken: text("access_token"),
		refreshToken: text("refresh_token"),
		idToken: text("id_token"),
		accessTokenExpiresAt: timestamp("access_token_expires_at", { withTimezone: true }),
		refreshTokenExpiresAt: timestamp("refresh_token_expires_at", { withTimezone: true }),
		scope: text("scope"),
		createdAt: stamp("created_at"),
		updatedAt: updatedStamp("updated_at"),
	},
	(table) => [index("account_user_id_idx").on(table.userId)],
);

/** Short-lived tokens: email verification, password reset. */
export const verification = pgTable(
	"verification",
	{
		id: primaryKey(),
		identifier: text("identifier").notNull(),
		value: text("value").notNull(),
		expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
		createdAt: stamp("created_at"),
		updatedAt: updatedStamp("updated_at"),
	},
	(table) => [index("verification_identifier_idx").on(table.identifier)],
);

/**
 * The workspace. Every other table carries a `workspace_id`, directly or through
 * its parent, and every query is scoped by it.
 */
export const workspace = pgTable(
	"workspace",
	{
		id: primaryKey(),
		name: text("name").notNull(),
		// URL-facing identifier: `/acme`. Unique across the server.
		slug: text("slug").notNull(),
		/** Legacy value retained for upgrades. Routines and reports choose their own time zones. */
		timeZone: text("time_zone").notNull().default(DEFAULT_TIME_ZONE),
		/** When its setup was finished; null while it is still being set up. */
		setUpAt: timestamp("set_up_at", { withTimezone: true }),
		deleting: boolean("deleting").notNull().default(false),
		createdAt: stamp("created_at"),
		updatedAt: updatedStamp("updated_at"),
	},
	(table) => [uniqueIndex("workspace_slug_idx").on(table.slug)],
);

/**
 * Who belongs to a workspace, and whether they may administer it.
 *
 * `membership_owner_idx` lets a workspace have one owner at most. That
 * it has one at least is `Membership`'s to keep: the creator is made owner, and
 * the owner's row changes only when the owner hands over ownership.
 */
export const membership = pgTable(
	"membership",
	{
		id: primaryKey(),
		workspaceId: uuid("workspace_id")
			.notNull()
			.references(() => workspace.id, { onDelete: "cascade" }),
		userId: uuid("user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		role: workspaceRole("role").notNull().default("editor"),
		/** Revoked membership retained until its Personal Assistant’s computer is gone. */
		leaving: boolean("leaving").notNull().default(false),
		createdAt: stamp("created_at"),
	},
	(table) => [
		uniqueIndex("membership_idx").on(table.workspaceId, table.userId),
		index("membership_user_id_idx").on(table.userId),
		uniqueIndex("membership_owner_idx").on(table.workspaceId).where(sql`${table.role} = 'owner'`),
		check("membership_owner_stays", sql`not ${table.leaving} or ${table.role} <> 'owner'`),
		check("membership_role_check", inArray(table.role, WORKSPACE_ROLES).inlineParams()),
	],
);

/**
 * A mention names the same user after a rename, departure or return. Only a
 * membership grants access. The membership insert trigger assigns this handle.
 */
export const memberHandle = pgTable(
	"member_handle",
	{
		workspaceId: uuid("workspace_id")
			.notNull()
			.references(() => workspace.id, { onDelete: "cascade" }),
		userId: uuid("user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		handle: text("handle").notNull(),
		assignedAt: stamp("assigned_at"),
	},
	(table) => [
		compositePrimaryKey({ columns: [table.workspaceId, table.userId] }),
		uniqueIndex("member_handle_idx").on(table.workspaceId, table.handle),
	],
);

/** An invitation to join a workspace, addressed to an email. */
export const invitation = pgTable(
	"invitation",
	{
		id: primaryKey(),
		workspaceId: uuid("workspace_id")
			.notNull()
			.references(() => workspace.id, { onDelete: "cascade" }),
		// Stored lower-cased, and compared with the account's address lower-cased.
		email: text("email").notNull(),
		role: workspaceRole<AssignableWorkspaceRole | "viewer">("role").notNull().default("editor"),
		status: text("status")
			.$type<"pending" | "accepted" | "canceled">()
			.notNull()
			.default("pending"),
		inviterId: uuid("inviter_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
		createdAt: stamp("created_at"),
	},
	(table) => [
		index("invitation_workspace_id_idx").on(table.workspaceId),
		index("invitation_email_idx").on(table.email),
		check(
			"invitation_role_check",
			sql`${inArray(table.role, ASSIGNABLE_WORKSPACE_ROLES).inlineParams()} or (${table.role} = 'viewer' and ${table.status} <> 'pending')`,
		),
		check("invitation_status_check", sql`${table.status} in ('pending', 'accepted', 'canceled')`),
	],
);

/**
 * A member-created project may have no bots or no default. A bot's own
 * project always has that bot as its default. A personal project is private
 * to one member. Older shared histories stay separate until migration.
 *
 * The default bot foreign key is deferred so a bot and its own project
 * can be deleted together.
 */
export const project = pgTable(
	"project",
	{
		id: primaryKey(),
		workspaceId: uuid("workspace_id")
			.notNull()
			.references(() => workspace.id, { onDelete: "cascade" }),
		name: text("name").notNull(),
		slug: text("slug").notNull(),
		// One of the contract's project colour names, as `bot.color` is a bot's.
		// Null reads as the default colour.
		color: text("color").$type<ProjectColor>(),
		description: text("description"),
		visibility: text("visibility").$type<"public" | "private">().notNull().default("public"),
		// Who made it. Kept when they leave the workspace; cleared when their account is deleted.
		createdById: uuid("created_by_id").references(() => user.id, { onDelete: "set null" }),
		/** The default bot for unaddressed messages and untargeted automations. */
		leadBotId: uuid("lead_bot_id").references((): AnyPgColumn => bot.id),
		/** On a bot's default project: the bot, which it goes with. */
		defaultOfBotId: uuid("default_of_bot_id").references((): AnyPgColumn => bot.id, {
			onDelete: "cascade",
		}),
		/** The server identity survives leaving and rejoining this workspace. */
		personalMemberId: uuid("personal_member_id").references(() => user.id),
		// Only the member's own direct chats use this. Runs never inherit it.
		directChatAccess: jsonb("direct_chat_access").$type<DirectChatAccess>(),
		deleting: boolean("deleting").notNull().default(false),
		createdAt: stamp("created_at"),
		updatedAt: updatedStamp("updated_at"),
	},
	(table) => [
		check("project_visibility_check", sql`${table.visibility} in ('public', 'private')`),
		// A default project is led by its own bot.
		check(
			"project_default_led_by_its_bot",
			sql`${table.defaultOfBotId} is null or ${table.leadBotId} is not distinct from ${table.defaultOfBotId}`,
		),
		// A default project's slug is never in an address, so it never takes one from a project members name.
		uniqueIndex("project_slug_idx")
			.on(table.workspaceId, table.slug)
			.where(sql`${table.defaultOfBotId} is null`),
		uniqueIndex("project_id_workspace_id_idx").on(table.id, table.workspaceId),
		check(
			"personal_project_has_bot",
			sql`${table.personalMemberId} is null or (${table.defaultOfBotId} is not null and ${table.visibility} = 'private')`,
		),
		uniqueIndex("project_default_of_bot_idx")
			.on(table.defaultOfBotId)
			.where(sql`${table.personalMemberId} is null`),
		uniqueIndex("project_personal_bot_member_idx").on(table.defaultOfBotId, table.personalMemberId),
		index("project_lead_bot_idx").on(table.leadBotId),
	],
);

/**
 * A project role belongs to a workspace member. Membership grants
 * access to the project. A bot's default project has no members or roles.
 */
export const projectMember = pgTable(
	"project_member",
	{
		id: primaryKey(),
		workspaceId: uuid("workspace_id").notNull(),
		projectId: uuid("project_id").notNull(),
		memberId: uuid("member_id").notNull(),
		role: text("role").$type<ProjectRole>().notNull().default("contributor"),
		pinPosition: integer("pin_position"),
		createdAt: stamp("created_at"),
	},
	(table) => [
		check("project_member_role_check", inArray(table.role, PROJECT_ROLES).inlineParams()),
		foreignKey({
			columns: [table.projectId, table.workspaceId],
			foreignColumns: [project.id, project.workspaceId],
			name: "project_member_project_workspace_fkey",
		}).onDelete("cascade"),
		foreignKey({
			columns: [table.workspaceId, table.memberId],
			foreignColumns: [membership.workspaceId, membership.userId],
			name: "project_member_membership_fkey",
		}).onDelete("cascade"),
		uniqueIndex("project_member_idx").on(table.projectId, table.memberId),
		// "Which projects can this member see", which is every sidebar load.
		index("project_member_member_id_idx").on(table.memberId),
	],
);

/**
 * Keep the original actor and member IDs after either leaves the workspace.
 * A null role marks the start or end of membership.
 */
export const projectRoleChange = pgTable(
	"project_role_change",
	{
		id: primaryKey(),
		projectId: uuid("project_id")
			.notNull()
			.references(() => project.id, { onDelete: "cascade" }),
		actorId: uuid("actor_id").notNull(),
		memberId: uuid("member_id").notNull(),
		previousRole: text("previous_role").$type<ProjectRole>(),
		nextRole: text("next_role").$type<ProjectRole>(),
		createdAt: stamp("created_at"),
	},
	(table) => [
		index("project_role_change_project_idx").on(table.projectId, table.createdAt),
		check(
			"project_role_change_previous_check",
			inArray(table.previousRole, PROJECT_ROLES).inlineParams(),
		),
		check("project_role_change_next_check", inArray(table.nextRole, PROJECT_ROLES).inlineParams()),
		check(
			"project_role_change_differs",
			sql`${table.previousRole} is distinct from ${table.nextRole}`,
		),
	],
);

/**
 * A bot: a name, an avatar, instructions and the tools it may reach for.
 *
 * A row is one of three things: a bot members made (`system_bot_key` and
 * `assistant_of` both null), including unpublished Shared bots; a Personal
 * Assistant (`assistant_of` names the member it is for, who is its creator),
 * a personal bot of which a member may have several; or a system bot
 * (`system_bot_key` names it), which works in the background for the whole
 * workspace and nobody talks to.
 *
 * A Personal Assistant holds its member twice, in `created_by_id` and
 * `assistant_of`, which the check below keeps equal. `created_by_id` says
 * whose a bot is, an assistant's included: whom it reaches and acts for, who
 * manages it and who approves its calls. `assistant_of` says only that it is
 * a Personal Assistant, and ties it to its member's membership, so a departure
 * deletes it with the membership (`bot_assistant_membership_fkey`). They can't
 * be one column: `created_by_id` outlives a membership, as a personal bot's
 * creator stays its creator after leaving, while an assistant goes with it.
 *
 * Any may have no `model`, which means nobody has chosen one. That is a
 * state the product allows rather than a broken row: a system bot does not
 * run, and other bots' turns refuse with a reason naming it.
 *
 * Shared bots reserve a handle across the workspace. Personal bots can
 * share one across creators. Neither can take a member or group handle.
 * The bot handle trigger checks changes across both tables and visibilities.
 *
 * `color`, `eyes` and `shape` are the whole avatar. Small columns rather than
 * an image, which is what lets a bot created at run time have an avatar at all.
 *
 * Every bot but a system bot has a default project, where its own chats
 * live, made with it by the `bot_default_project` trigger, which Drizzle has
 * no way to declare, in `20261125093952_bots_projects_and_chats`.
 */
export const bot = pgTable(
	"bot",
	{
		id: primaryKey(),
		workspaceId: uuid("workspace_id")
			.notNull()
			.references(() => workspace.id, { onDelete: "cascade" }),
		name: text("name").notNull(),
		handle: text("handle").notNull(),
		/** Earlier messages can't address this bot by its current handle. */
		handleSince: stamp("handle_since"),
		systemBotKey: text("system_bot_key").$type<SystemBotKey>(),
		// Replies and private projects keep this identity after the bot stops.
		deleted: boolean("deleted").notNull().default(false),
		// A draft reserves a Shared handle, but only its creator can use it.
		visibility: text("visibility").$type<BotVisibility>().notNull().default("public"),
		// On a Personal Assistant: the member whose membership it goes with, who
		// is also its creator. Whose it is is read from `createdById`.
		assistantOf: uuid("assistant_of"),
		description: text("description"),
		// One of the contract's colour names. Not a Postgres enum: the palette is
		// the contract's to state, and an enum here would be a second place to change it.
		color: text("color").$type<BotColor>().notNull(),
		eyes: text("eyes").$type<BotEyes>().notNull(),
		shape: text("shape").$type<BotShape>().notNull().default("circle"),
		// Null when nobody has chosen one, or somebody has cleared it. A system
		// bot with no model does not run; a turn of a bot members talk to refuses.
		model: text("model"),
		instructions: text("instructions").notNull().default(""),
		// A Shared bot's grants and pending approvals refer to the configuration the member saw.
		accessRevision: integer("access_revision").notNull().default(0),
		// The built-in tools switched off for this bot, by key. What is off
		// rather than what is on, so a new tool reaches every existing bot.
		disabledTools: jsonb("disabled_tools").$type<string[]>().notNull().default([]),
		// Computer access is off until someone who manages this bot enables it.
		usesComputer: boolean("uses_computer").notNull().default(false),
		// Whether it browses so members watching can follow, which is slower.
		naturalBrowsing: boolean("natural_browsing").notNull().default(false),
		// Who made it. Kept when they leave the workspace; cleared when their account is deleted.
		createdById: uuid("created_by_id").references(() => user.id, { onDelete: "set null" }),
		createdAt: stamp("created_at"),
		updatedAt: updatedStamp("updated_at"),
	},
	(table) => [
		check(
			"bot_visibility_check",
			sql`${table.visibility} in ('public', 'private', 'personal', 'draft')`,
		),
		// A Personal Assistant is a personal bot its member made. Its creator is
		// cleared only as their account goes, which takes their membership too.
		check(
			"bot_personal_assistant_check",
			sql`${table.assistantOf} is null or (${table.visibility} = 'personal' and (${table.createdById} is null or ${table.createdById} = ${table.assistantOf}))`,
		),
		// A Personal Assistant goes with its member's membership.
		foreignKey({
			columns: [table.workspaceId, table.assistantOf],
			foreignColumns: [membership.workspaceId, membership.userId],
			name: "bot_assistant_membership_fkey",
		}).onDelete("cascade"),
		// How members address a bot, so one of each per workspace. System bots
		// and Personal bots are never addressed by others.
		uniqueIndex("bot_name_idx")
			.on(table.workspaceId, sql`lower(${table.name})`)
			.where(
				sql`${table.systemBotKey} is null and ${table.visibility} <> 'personal' and not ${table.deleted}`,
			),
		uniqueIndex("bot_handle_idx")
			.on(table.workspaceId, table.handle)
			.where(
				sql`${table.systemBotKey} is null and ${table.visibility} <> 'personal' and not ${table.deleted}`,
			),
		// A member's Personal bots are told apart by handle, as their
		// addresses in the web app are.
		uniqueIndex("bot_personal_handle_idx")
			.on(table.workspaceId, table.createdById, table.handle)
			.where(sql`${table.visibility} = 'personal' and not ${table.deleted}`),
		// One of each system bot per workspace. Other bots never collide here: their
		// `system_bot_key` is null, and nulls are distinct in a btree index.
		// It is also the workspace-prefixed index "every bot in this workspace"
		// scans, so a second index on `workspace_id` alone would only cost writes.
		uniqueIndex("bot_system_bot_key_idx").on(table.workspaceId, table.systemBotKey),
		uniqueIndex("bot_id_workspace_id_idx").on(table.id, table.workspaceId),
	],
);

/** Only existing restricted bots have an audience to preserve during migration. */
export const botMember = pgTable(
	"bot_member",
	{
		id: primaryKey(),
		workspaceId: uuid("workspace_id").notNull(),
		botId: uuid("bot_id").notNull(),
		memberId: uuid("member_id").notNull(),
		createdAt: stamp("created_at"),
	},
	(table) => [
		foreignKey({
			columns: [table.botId, table.workspaceId],
			foreignColumns: [bot.id, bot.workspaceId],
			name: "bot_member_bot_workspace_fkey",
		}).onDelete("cascade"),
		foreignKey({
			columns: [table.workspaceId, table.memberId],
			foreignColumns: [membership.workspaceId, membership.userId],
			name: "bot_member_membership_fkey",
		}).onDelete("cascade"),
		uniqueIndex("bot_member_idx").on(table.botId, table.memberId),
		index("bot_member_member_id_idx").on(table.memberId),
	],
);

/** Only Shared bots have assignable Managers. Personal bots belong to their creator. */
export const botManager = pgTable(
	"bot_manager",
	{
		workspaceId: uuid("workspace_id").notNull(),
		botId: uuid("bot_id").notNull(),
		memberId: uuid("member_id").notNull(),
	},
	(table) => [
		compositePrimaryKey({ columns: [table.botId, table.memberId] }),
		foreignKey({
			columns: [table.botId, table.workspaceId],
			foreignColumns: [bot.id, bot.workspaceId],
			name: "bot_manager_bot_workspace_fkey",
		}).onDelete("cascade"),
		foreignKey({
			columns: [table.workspaceId, table.memberId],
			foreignColumns: [membership.workspaceId, membership.userId],
			name: "bot_manager_membership_fkey",
		}).onDelete("cascade"),
		index("bot_manager_member_idx").on(table.memberId),
	],
);

/** Keep the original IDs when a Manager leaves or the bot is deleted. */
export const botManagerChange = pgTable("bot_manager_change", {
	id: primaryKey(),
	botId: uuid("bot_id").notNull(),
	actorId: uuid("actor_id").notNull(),
	memberId: uuid("member_id").notNull(),
	added: boolean("added").notNull(),
	createdAt: stamp("created_at"),
});

export type ProjectRow = typeof project.$inferSelect;
export type BotRow = typeof bot.$inferSelect;

/** Keep the actor, bot and project IDs even after a deletion. Bots have no project role. */
export const projectBotChange = pgTable("project_bot_change", {
	id: primaryKey(),
	projectId: uuid("project_id").notNull(),
	botId: uuid("bot_id").notNull(),
	actorId: uuid("actor_id").notNull(),
	added: boolean("added").notNull(),
	createdAt: stamp("created_at"),
});

/** Immutable cutover record. Project deletion must not erase the audit trail. */
export const botHistoryUpgrade = pgTable("bot_history_upgrade", {
	projectId: uuid("project_id").primaryKey(),
	workspaceId: uuid("workspace_id").notNull(),
	botId: uuid("bot_id").notNull(),
	visibility: text("visibility").notNull(),
	managerId: uuid("manager_id"),
	personalMemberId: uuid("personal_member_id"),
	readerIds: uuid("reader_ids").array().notNull(),
	detachedProjectIds: uuid("detached_project_ids").array().notNull(),
	pausedAutomationIds: uuid("paused_automation_ids").array().notNull(),
	operator: text("operator").notNull().default(sql`session_user`),
	createdAt: stamp("created_at"),
});

/** A bot in a project. */
export const projectBot = pgTable(
	"project_bot",
	{
		workspaceId: uuid("workspace_id").notNull(),
		computerGranted: boolean("computer_granted").notNull().default(false),
		projectId: uuid("project_id").notNull(),
		botId: uuid("bot_id").notNull(),
		createdAt: stamp("created_at"),
	},
	(table) => [
		compositePrimaryKey({ columns: [table.projectId, table.botId] }),
		foreignKey({
			columns: [table.projectId, table.workspaceId],
			foreignColumns: [project.id, project.workspaceId],
			name: "project_bot_project_workspace_fkey",
		}).onDelete("cascade"),
		foreignKey({
			columns: [table.botId, table.workspaceId],
			foreignColumns: [bot.id, bot.workspaceId],
			name: "project_bot_bot_workspace_fkey",
		}).onDelete("cascade"),
		index("project_bot_bot_id_idx").on(table.botId),
	],
);

/** Each member can ask once per target. Leaving ends requests made by or for that member. */
export const projectAccessRequest = pgTable(
	"project_access_request",
	{
		id: primaryKey(),
		workspaceId: uuid("workspace_id").notNull(),
		projectId: uuid("project_id").notNull(),
		requestedById: uuid("requested_by_id").notNull(),
		memberId: uuid("member_id"),
		botId: uuid("bot_id"),
	},
	(table) => [
		check(
			"project_access_request_one_target",
			sql`(${table.memberId} is null) <> (${table.botId} is null)`,
		),
		foreignKey({
			columns: [table.projectId, table.workspaceId],
			foreignColumns: [project.id, project.workspaceId],
			name: "project_access_request_project_fkey",
		}).onDelete("cascade"),
		foreignKey({
			columns: [table.projectId, table.requestedById],
			foreignColumns: [projectMember.projectId, projectMember.memberId],
			name: "project_access_request_sender_fkey",
		}).onDelete("cascade"),
		foreignKey({
			columns: [table.workspaceId, table.memberId],
			foreignColumns: [membership.workspaceId, membership.userId],
			name: "project_access_request_member_fkey",
		}).onDelete("cascade"),
		foreignKey({
			columns: [table.botId, table.workspaceId],
			foreignColumns: [bot.id, bot.workspaceId],
			name: "project_access_request_bot_fkey",
		}).onDelete("cascade"),
		uniqueIndex("project_access_request_member_idx").on(
			table.projectId,
			table.memberId,
			table.requestedById,
		),
		uniqueIndex("project_access_request_bot_idx").on(
			table.projectId,
			table.botId,
			table.requestedById,
		),
	],
);

/** A bot a member pinned to their sidebar. */
export const pinnedBot = pgTable(
	"pinned_bot",
	{
		workspaceId: uuid("workspace_id").notNull(),
		memberId: uuid("member_id").notNull(),
		botId: uuid("bot_id").notNull(),
		pinPosition: integer("pin_position").notNull().default(0),
		createdAt: stamp("created_at"),
	},
	(table) => [
		compositePrimaryKey({ columns: [table.memberId, table.botId] }),
		foreignKey({
			columns: [table.workspaceId, table.memberId],
			foreignColumns: [membership.workspaceId, membership.userId],
			name: "pinned_bot_membership_fkey",
		}).onDelete("cascade"),
		foreignKey({
			columns: [table.botId, table.workspaceId],
			foreignColumns: [bot.id, bot.workspaceId],
			name: "pinned_bot_bot_workspace_fkey",
		}).onDelete("cascade"),
		index("pinned_bot_bot_id_idx").on(table.botId),
	],
);

/** IDs retained for Managers reconnecting legacy automations. No credentials or trigger payloads. */
export const connectorReconnection = pgTable("connector_reconnection", {
	id: primaryKey(),
	workspaceId: uuid("workspace_id").notNull(),
	projectId: uuid("project_id").notNull(),
	sourceProjectId: uuid("source_project_id"),
	connectorId: uuid("connector_id"),
	botId: uuid("bot_id"),
	triggerId: uuid("trigger_id"),
	pausedAutomationIds: uuid("paused_automation_ids").array().notNull(),
	createdAt: stamp("created_at"),
});
