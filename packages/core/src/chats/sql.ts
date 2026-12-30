import type {
	ApprovalClosureReason,
	AutomationProjectAccess,
	AutomationState,
	AutomationTrigger,
	AutomationTriggerAuthor,
	AutomationTriggerKind,
	ChatKind,
	FileWriteOutcome,
	FloorTurnReason,
	JsonValue,
	MessageStatus,
	RunState,
	RunTrigger,
	RunTriggerKind,
	SystemBotKey,
	ToolApprovalStatus,
	ToolCallStatus,
	WrittenFileKind,
} from "@sugabots/contracts";
import type { UserText } from "@sugabots/errors";
import { sql } from "drizzle-orm";
import {
	type AnyPgColumn,
	boolean,
	check,
	foreignKey,
	index,
	integer,
	jsonb,
	pgTable,
	pgView,
	text,
	timestamp,
	uniqueIndex,
	uuid,
} from "drizzle-orm/pg-core";
import { primaryKey, stamp, updatedStamp } from "../database/sql.ts";
import type { ResolvedTargets } from "../operations/operation.ts";
import type { StoredTurnAdmission } from "../principal.ts";
import { bot, project, user, workspace } from "../workspaces/sql.ts";

/**
 * Work a named project bot or the project default does on its own.
 * A bot's own automations are its default project's.
 */
export const automation = pgTable(
	"automation",
	{
		id: primaryKey(),
		workspaceId: uuid("workspace_id")
			.notNull()
			.references(() => workspace.id, { onDelete: "cascade" }),
		projectId: uuid("project_id").notNull(),
		/** Null follows the default. Keep a named bot even if it leaves the project. */
		targetBotId: uuid("target_bot_id"),
		/** Only for this member's private automation. No saved choices means no other projects. */
		projectAccess: jsonb("project_access").$type<AutomationProjectAccess>(),
		name: text("name").notNull(),
		instructions: text("instructions").notNull(),
		state: text("state").$type<AutomationState>().notNull().default("enabled"),
		/**
		 * When the automation paused itself after two failed runs in a row, until
		 * somebody turns it on again or pauses it by hand.
		 */
		pausedAfterFailuresAt: timestamp("paused_after_failures_at", { withTimezone: true }),
		pauseAfterFailuresPendingAt: timestamp("pause_after_failures_pending_at", {
			withTimezone: true,
		}),
		createdById: uuid("created_by_id").references(() => user.id, { onDelete: "set null" }),
		/** Set when a bot working in the project made it, at `createdById`'s request. */
		createdByBotId: uuid("created_by_bot_id").references(() => bot.id, { onDelete: "set null" }),
		deletedAt: timestamp("deleted_at", { withTimezone: true }),
		createdAt: stamp("created_at"),
		updatedAt: updatedStamp("updated_at"),
	},
	(table) => [
		foreignKey({
			columns: [table.projectId, table.workspaceId],
			foreignColumns: [project.id, project.workspaceId],
			name: "automation_project_workspace_fkey",
		}).onDelete("cascade"),
		foreignKey({
			columns: [table.targetBotId, table.workspaceId],
			foreignColumns: [bot.id, bot.workspaceId],
			name: "automation_target_bot_workspace_fkey",
		}),
		check("automation_state_valid", sql`${table.state} in ('enabled', 'paused')`),
		check(
			"automation_paused_after_failures_valid",
			sql`${table.pausedAfterFailuresAt} is null or ${table.state} = 'paused'`,
		),
		uniqueIndex("automation_project_name_idx")
			.on(table.projectId, table.name)
			.where(sql`${table.deletedAt} is null`),
		index("automation_pending_pause_idx")
			.on(table.id)
			.where(sql`${table.pauseAfterFailuresPendingAt} is not null`),
		uniqueIndex("automation_id_workspace_id_idx").on(table.id, table.workspaceId),
	],
);

/**
 * A routine or trigger that starts an automation; an automation may have several, of any
 * kinds, or none and run only when someone runs it. `settings` holds what
 * each kind is, with the kind; a webhook keeps its secret in its own column,
 * and a routine its next time, while its automation is enabled.
 */
export const automationTrigger = pgTable(
	"automation_trigger",
	{
		id: primaryKey(),
		workspaceId: uuid("workspace_id").notNull(),
		automationId: uuid("automation_id").notNull(),
		/** Follows `settings`, so the kind and its settings can't disagree. */
		kind: text("kind")
			.$type<AutomationTriggerKind>()
			.generatedAlwaysAs(sql`settings->>'kind'`)
			.notNull(),
		settings: jsonb("settings").$type<AutomationTriggerSettings>().notNull(),
		/** A webhook's secret, encrypted by `Secrets` for that one use: checking a signature needs the secret itself. */
		secretEncrypted: text("secret_encrypted"),
		/** When a routine next runs its automation; null while the automation is paused. */
		nextScheduledAt: timestamp("next_scheduled_at", { withTimezone: true }),
		createdAt: stamp("created_at"),
		updatedAt: updatedStamp("updated_at"),
		legacyBearerSecretDigest: text("legacy_bearer_secret_digest"),
		secretRestrictedToAdmins: boolean("secret_restricted_to_admins"),
		migratedGitHubConnectorId: uuid("migrated_github_connector_id"),
	},
	(table) => [
		foreignKey({
			columns: [table.automationId, table.workspaceId],
			foreignColumns: [automation.id, automation.workspaceId],
			name: "automation_trigger_automation_workspace_fkey",
		}).onDelete("cascade"),
		check(
			"automation_trigger_secret_valid",
			sql`${table.secretEncrypted} is null or ${table.kind} = 'webhook'`,
		),
		check(
			"automation_trigger_legacy_bearer_secret_valid",
			sql`${table.legacyBearerSecretDigest} is null or (${table.secretRestrictedToAdmins} is true and ${table.secretEncrypted} is null and ${table.kind} = 'webhook' and ${table.settings}->'auth'->>'kind' is not distinct from 'bearer')`,
		),
		check(
			"automation_trigger_routine_valid",
			sql`${table.kind} = 'routine' or ${table.nextScheduledAt} is null`,
		),
		index("automation_trigger_automation_idx").on(table.automationId, table.createdAt),
		index("automation_trigger_migrated_github_connector_idx")
			.on(table.migratedGitHubConnectorId)
			.where(sql`${table.migratedGitHubConnectorId} is not null`),
		index("automation_trigger_due_idx")
			.on(table.nextScheduledAt, table.id)
			.where(sql`${table.nextScheduledAt} is not null`),
	],
);

/** The kinds of chat members open and post in. */
export const OPENABLE_CHAT_KINDS = [
	"project_chat",
	"automation_feed",
	"run",
] as const satisfies readonly ChatKind[];

/**
 * A project's chat, an automation run or feed, or a system bot's chat: what
 * every kind has. What makes each kind what it is lives in the kind's own
 * table, keyed by the same id (`project_chat`, `run`, `automation_feed`,
 * `system_chat`), and `placedChat` reads them back together.
 *
 * Every chat has exactly the kind row its kind says. A kind row can
 * only name a chat of its kind (each references `(id, kind)`), the
 * `chat_has_kind_row` trigger refuses, at commit, a chat left
 * without one, and deleting a kind row deletes its chat.
 *
 * Deleting a chat, by any route including its workspace's, project's
 * or bot's cascade, queues its blobs for deletion: see `blob_deletion`.
 */
export const chat = pgTable(
	"chat",
	{
		id: primaryKey(),
		workspaceId: uuid("workspace_id")
			.notNull()
			.references(() => workspace.id, { onDelete: "cascade" }),
		kind: text("kind").$type<ChatKind>().notNull(),
		title: text("title").notNull(),
		createdAt: stamp("created_at"),
		updatedAt: updatedStamp("updated_at"),
	},
	(table) => [
		check(
			"chat_kind_valid",
			sql`${table.kind} in ('project_chat', 'run', 'automation_feed', 'system_chat')`,
		),
		// What each kind table points at, so a kind row only names a chat of its kind.
		uniqueIndex("chat_id_kind_idx").on(table.id, table.kind),
		uniqueIndex("chat_id_kind_workspace_idx").on(table.id, table.kind, table.workspaceId),
		index("chat_workspace_created_at_idx").on(table.workspaceId, table.createdAt),
		index("chat_workspace_updated_at_idx").on(table.workspaceId, table.updatedAt),
	],
);

export const computerFolderMove = pgTable(
	"computer_folder_move",
	{
		fromChatId: uuid("from_chat_id").primaryKey(),
		toChatId: uuid("to_chat_id").notNull(),
	},
	(table) => [
		foreignKey({
			columns: [table.toChatId],
			foreignColumns: [chat.id],
			name: "computer_folder_move_to_chat_fkey",
		}).onDelete("cascade"),
		index("computer_folder_move_to_chat_idx").on(table.toChatId),
	],
);

/** A kind table's `kind`: always its own kind, so its row can only name a chat of that kind. */
const kindOf = <Kind extends ChatKind>(kind: Kind) =>
	text("kind")
		.$type<Kind>()
		.notNull()
		.generatedAlwaysAs(sql.raw(`'${kind}'`));

/** A kind row's chat, which must be of the row's kind and in the row's workspace. */
const chatOfKind = (
	table: { chatId: AnyPgColumn; kind: AnyPgColumn; workspaceId: AnyPgColumn },
	name: string,
) =>
	foreignKey({
		columns: [table.chatId, table.kind, table.workspaceId],
		foreignColumns: [chat.id, chat.kind, chat.workspaceId],
		name,
	}).onDelete("cascade");

/**
 * One of a project's chats: a project is made of its chats, with no main
 * chat beside them. A bot's chats are its default project's.
 */
export const projectChat = pgTable(
	"project_chat",
	{
		chatId: uuid("chat_id").primaryKey(),
		kind: kindOf("project_chat"),
		workspaceId: uuid("workspace_id").notNull(),
		projectId: uuid("project_id").notNull(),
		/**
		 * When somebody marked the chat resolved, which moves it off the list
		 * until something new is posted in it or it is reopened.
		 */
		resolvedAt: timestamp("resolved_at", { withTimezone: true }),
		startRetryKey: uuid("start_retry_key"),
		/** The member who started it, when known for an upgraded chat. */
		startedById: uuid("started_by_id").references(() => user.id, { onDelete: "restrict" }),
	},
	(table) => [
		chatOfKind(table, "project_chat_chat_fkey"),
		foreignKey({
			columns: [table.projectId, table.workspaceId],
			foreignColumns: [project.id, project.workspaceId],
			name: "project_chat_project_workspace_fkey",
		}).onDelete("cascade"),
		index("project_chat_project_idx").on(table.projectId),
		uniqueIndex("project_chat_start_retry_idx")
			.on(table.projectId, table.startedById, table.startRetryKey)
			.where(sql`${table.startRetryKey} is not null`),
	],
);

/**
 * An automation's own chat, where each of its runs posts its result.
 * Replies go to the author and new questions go to the automation's current target.
 */
export const automationFeed = pgTable(
	"automation_feed",
	{
		chatId: uuid("chat_id").primaryKey(),
		kind: kindOf("automation_feed"),
		workspaceId: uuid("workspace_id").notNull(),
		automationId: uuid("automation_id").notNull(),
	},
	(table) => [
		chatOfKind(table, "automation_feed_chat_fkey"),
		foreignKey({
			columns: [table.automationId, table.workspaceId],
			foreignColumns: [automation.id, automation.workspaceId],
			name: "automation_feed_automation_workspace_fkey",
		}).onDelete("cascade"),
		// One feed per automation.
		uniqueIndex("automation_feed_automation_idx").on(table.automationId),
	],
);

/**
 * Where a system bot works on another chat, which it serves rather
 * than belongs to: one per system bot per served chat, hidden from
 * every list.
 */
export const systemChat = pgTable(
	"system_chat",
	{
		chatId: uuid("chat_id").primaryKey(),
		kind: kindOf("system_chat"),
		workspaceId: uuid("workspace_id").notNull(),
		/** The system bot working here. */
		botId: uuid("bot_id").notNull(),
		systemBotKey: text("system_bot_key").$type<SystemBotKey>().notNull(),
		servedChatId: uuid("served_chat_id")
			.notNull()
			.references((): AnyPgColumn => chat.id, { onDelete: "cascade" }),
	},
	(table) => [
		chatOfKind(table, "system_chat_chat_fkey"),
		foreignKey({
			columns: [table.botId, table.workspaceId],
			foreignColumns: [bot.id, bot.workspaceId],
			name: "system_chat_bot_workspace_fkey",
		}).onDelete("cascade"),
		uniqueIndex("system_chat_served_key_idx").on(table.servedChatId, table.systemBotKey),
	],
);

/**
 * One time an automation ran, in its own chat. An automation is
 * deleted by marking it so, keeping its runs; only deleting its project
 * deletes it, and its runs with it.
 */
export const automationRun = pgTable(
	"run",
	{
		id: primaryKey(),
		automationId: uuid("automation_id")
			.notNull()
			.references(() => automation.id, { onDelete: "cascade" }),
		workspaceId: uuid("workspace_id")
			.notNull()
			.references(() => workspace.id, { onDelete: "cascade" }),
		/** The bot selected when the run was queued. */
		botId: uuid("bot_id").notNull(),
		/** The run's own chat, where its bot works. */
		chatId: uuid("chat_id").notNull(),
		kind: kindOf("run"),
		/** The trigger that started it; null for a run someone started, or once the trigger is removed. */
		triggerId: uuid("trigger_id").references(() => automationTrigger.id, { onDelete: "set null" }),
		triggerKind: text("trigger_kind").$type<RunTriggerKind>().notNull(),
		triggerIdentity: text("trigger_identity"),
		trigger: jsonb("trigger").$type<RunTrigger>().notNull(),
		automationName: text("automation_name").notNull(),
		instructions: text("instructions").notNull(),
		state: text("state").$type<RunState>().notNull().default("queued"),
		error: text("error").$type<UserText>(),
		pendingTerminalState: text("pending_terminal_state").$type<"failed" | "cancelled">(),
		pendingTerminalError: text("pending_terminal_error").$type<UserText>(),
		acceptedAt: stamp("accepted_at"),
		startedAt: timestamp("started_at", { withTimezone: true }),
		finishedAt: timestamp("finished_at", { withTimezone: true }),
		/**
		 * When somebody marked the run's chat resolved, as a project's chat is,
		 * which moves it off the list until something new is posted in it or it
		 * is reopened.
		 */
		resolvedAt: timestamp("resolved_at", { withTimezone: true }),
		createdAt: stamp("created_at"),
		updatedAt: updatedStamp("updated_at"),
	},
	(table) => [
		foreignKey({
			columns: [table.botId, table.workspaceId],
			foreignColumns: [bot.id, bot.workspaceId],
			name: "run_bot_workspace_fkey",
		}).onDelete("cascade"),
		foreignKey({
			columns: [table.automationId, table.workspaceId],
			foreignColumns: [automation.id, automation.workspaceId],
			name: "run_automation_workspace_fkey",
		}).onDelete("cascade"),
		chatOfKind(table, "run_chat_fkey"),
		check(
			"run_trigger_valid",
			sql`${table.trigger}->>'kind' = ${table.triggerKind}
				and (${table.triggerKind} = 'webhook' or ${table.triggerIdentity} is not null)
				and (${table.triggerKind} <> 'manual' or ${table.triggerId} is null)`,
		),
		check(
			"run_state_valid",
			sql`(
				${table.state} = 'queued'
				and ${table.startedAt} is null
				and ${table.finishedAt} is null
				and ${table.error} is null
			) or (
				${table.state} = 'running'
				and ${table.startedAt} is not null
				and ${table.finishedAt} is null
			) or (
				${table.state} in ('completed', 'failed', 'cancelled')
				and ${table.finishedAt} is not null
			)`,
		),
		check(
			"run_pending_terminal_valid",
			sql`(${table.pendingTerminalState} is null and ${table.pendingTerminalError} is null)
				or (${table.state} = 'running' and ${table.pendingTerminalState} = 'cancelled' and ${table.pendingTerminalError} is null)
				or (${table.state} = 'running' and ${table.pendingTerminalState} = 'failed' and ${table.pendingTerminalError} is not null)`,
		),
		uniqueIndex("run_chat_idx").on(table.chatId),
		// A trigger's retry of a delivery or an occurrence lands on the run it started.
		uniqueIndex("run_trigger_identity_idx")
			.on(table.triggerId, table.triggerIdentity)
			.where(sql`${table.triggerId} is not null and ${table.triggerIdentity} is not null`),
		uniqueIndex("run_manual_identity_idx")
			.on(table.automationId, table.triggerIdentity)
			.where(sql`${table.triggerKind} = 'manual'`),
		uniqueIndex("run_running_idx").on(table.automationId).where(sql`${table.state} = 'running'`),
		index("run_list_idx").on(table.automationId, table.acceptedAt, table.id),
	],
);

export const chatParticipant = pgTable(
	"chat_participant",
	{
		id: primaryKey(),
		chatId: uuid("chat_id")
			.notNull()
			.references(() => chat.id, { onDelete: "cascade" }),
		memberId: uuid("member_id").references(() => user.id, { onDelete: "cascade" }),
		botId: uuid("bot_id").references(() => bot.id, { onDelete: "cascade" }),
		createdAt: stamp("created_at"),
	},
	(table) => [
		check(
			"chat_participant_one_identity",
			sql`num_nonnulls(${table.memberId}, ${table.botId}) = 1`,
		),
		uniqueIndex("chat_participant_member_idx")
			.on(table.chatId, table.memberId)
			.where(sql`${table.memberId} is not null`),
		uniqueIndex("chat_participant_bot_idx")
			.on(table.chatId, table.botId)
			.where(sql`${table.botId} is not null`),
	],
);

/**
 * Why a bot was given a turn: a member mentioned it or replied to it, it was the default,
 * it leads a project whose chat got a message mentioning only members (`optional`: it
 * may stay silent), another bot's message mentioned it to ask for its help
 * (`collaboration`: it is that bot's helper), an automation ran, the bots it
 * asked for help have all answered (`hand_back`), it opened its setup
 * interview, or a bot started its chat for a member and briefed it.
 */
export type TurnReason =
	| "mention"
	| "reply"
	| "default"
	| "optional"
	| "collaboration"
	// An automation ran, whatever started it: a routine, a trigger or somebody by hand.
	| "automation"
	| "hand_back"
	| "interview"
	| "brief";

export type TurnStatus = "running" | "waiting" | "done" | "failed" | "cancelled";

/**
 * Why a turn was asked to end before it finished: a member interrupted it, the
 * automation run it works for ended, its asker or bot lost its chat, or an
 * approval it waited for expired.
 */
const TURN_END_REQUESTS = ["interrupted", "run_ended", "lost_reach", "approval_expired"] as const;
export type TurnEndRequest = (typeof TURN_END_REQUESTS)[number];

/** The name of the workflow that runs a turn, under which its lanes hold it. */
export const TURN_WORKFLOW = "turn";

/** The statuses of a turn that has not ended. */
export const ACTIVE_TURN_STATUSES = ["running", "waiting"] as const satisfies readonly TurnStatus[];

export const turn = pgTable(
	"turn",
	{
		id: primaryKey(),
		chatId: uuid("chat_id")
			.notNull()
			.references(() => chat.id, { onDelete: "cascade" }),
		botId: uuid("bot_id")
			.notNull()
			.references(() => bot.id, { onDelete: "cascade" }),
		triggerMessageId: uuid("trigger_message_id")
			.notNull()
			.references((): AnyPgColumn => message.id, { onDelete: "cascade" }),
		/**
		 * The workflow execution running this turn, including while it is
		 * suspended. A suspended turn resumes only in that execution.
		 */
		executionId: text("execution_id"),
		/**
		 * Which execution of the turn is the current one: its authenticator
		 * raises it each time the turn starts or resumes, in whatever process,
		 * and every write the bot loop makes for the turn checks the principal
		 * it acts for still carries it.
		 */
		executionNumber: integer("execution_number").notNull().default(0),
		admission: jsonb("admission").$type<StoredTurnAdmission>(),
		briefRecipientBotIds: uuid("brief_recipient_bot_ids").array(),
		status: text("status").$type<TurnStatus>().notNull(),
		model: text("model").notNull(),
		contextTokens: integer("context_tokens"),
		contextCapacity: integer("context_capacity"),
		/**
		 * Why the turn was asked to end, once it was (see `TurnEndRequest`): it
		 * runs no more tools, and ends telling members why.
		 */
		endRequested: text("end_requested").$type<TurnEndRequest>(),
		/**
		 * The member the turn acts for, worked out once, as it is made (see
		 * `askerColumns`): who wrote the message it answers, or when a bot's turn
		 * wrote it, that turn's asker; for a personal bot's run, its creator.
		 * None for another run's turn, and for one whose message comes back to
		 * nobody.
		 */
		askerId: uuid("asker_id").references((): AnyPgColumn => user.id, { onDelete: "restrict" }),
		/** Whether the message the turn answers comes back to its automation's trigger, as a run's does. */
		askedByAutomation: boolean("asked_by_automation").notNull().default(false),
		/**
		 * Its asker's messages that reached the turn while it worked, in arrival
		 * order, with the reason for each. Unread steers handed on leave this
		 * list and their messages trigger or join the turn that takes them.
		 */
		steers: jsonb("steers").$type<TurnSteer[]>().notNull().default([]),
		/**
		 * Runs since the turn last got anywhere: started, retried or resumed, and
		 * back to zero when it stops to wait for approvals. A turn that keeps
		 * stopping its process is given up on rather than run forever.
		 */
		runs: integer("runs").notNull().default(0),
		/** A write/delete tool call crossed its durable dispatch boundary. */
		writeOrDeleteStarted: boolean("write_or_delete_started").notNull().default(false),
		/**
		 * A failed turn its workflow starts again by itself, a retry, once it has
		 * waited. False for any other status, and once it starts again.
		 */
		retrying: boolean("retrying").notNull().default(false),
		/**
		 * When a retrying turn may run again, as its model's provider asked; none
		 * when the provider did not say, or the turn is not retrying. Kept with
		 * the failure, so a workflow that resumes after recording it still waits.
		 */
		retryAt: timestamp("retry_at", { withTimezone: true }),
		/**
		 * What the turn keeps to carry on from its last step, after waiting for
		 * approvals or a restart (see `TurnStore.TurnCheckpoint`). None once it ends.
		 */
		checkpoint: jsonb("checkpoint").$type<unknown>(),
		// Why this bot got the turn, for reading the floor's decision back later.
		reason: text("reason").$type<TurnReason>(),
		error: text("error").$type<UserText>(),
		startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
		finishedAt: timestamp("finished_at", { withTimezone: true }),
		createdAt: stamp("created_at"),
		updatedAt: updatedStamp("updated_at"),
	},
	(table) => [
		index("turn_chat_started_at_idx").on(table.chatId, table.startedAt),
		uniqueIndex("turn_trigger_bot_idx").on(table.triggerMessageId, table.botId),
		check(
			"turn_end_requested_valid",
			sql`${table.endRequested} in ('interrupted', 'run_ended', 'lost_reach', 'approval_expired')`,
		),
		index("turn_active_idx")
			.on(table.status, table.startedAt)
			.where(sql`${table.status} = 'running'`),
		// The sweep for lost cancels reads only turns asked to end, which are few
		// beside every turn there has been.
		index("turn_end_requested_idx")
			.on(table.status, table.finishedAt)
			.where(sql`${table.endRequested} is not null`),
		check("turn_failure_has_error", sql`${table.status} <> 'failed' or ${table.error} is not null`),
	],
);

export type BriefTurnRule = "memberBounds" | "askBeforeAllTools";

/** A turn a message joined: its bot, and the message it answers. */
export interface JoinedTurn {
	readonly botId: string;
	readonly triggerMessageId: string;
}

/** A steer a turn took: the message, and why the floor gave it to the turn's bot. */
export interface TurnSteer {
	readonly messageId: string;
	readonly reason: FloorTurnReason;
}

export const message = pgTable(
	"message",
	{
		id: primaryKey(),
		chatId: uuid("chat_id")
			.notNull()
			.references(() => chat.id, { onDelete: "cascade" }),
		retryKey: uuid("retry_key"),
		authorMemberId: uuid("author_member_id").references(() => user.id, { onDelete: "restrict" }),
		authorBotId: uuid("author_bot_id").references(() => bot.id, { onDelete: "cascade" }),
		automationTrigger: jsonb("automation_trigger").$type<AutomationTriggerAuthor>(),
		/** The calendar for work this message starts, kept private from other members. */
		timeZone: text("time_zone"),
		briefTurnRule: text("brief_turn_rule").$type<BriefTurnRule>(),
		status: text("status").$type<MessageStatus>().notNull(),
		parts: jsonb("parts").$type<StoredMessagePart[]>().notNull(),
		content: text("content").notNull(),
		mentions: jsonb("mentions").$type<string[]>().notNull().default([]),
		turnId: uuid("turn_id").references(() => turn.id, { onDelete: "set null" }),
		/**
		 * The turns this member's message joined rather than get one of its own,
		 * each by its bot and the message it answers: one of theirs waiting to
		 * start, or not yet opened, which reads up to the latest message that
		 * joined it.
		 */
		joinedTurns: jsonb("joined_turns").$type<JoinedTurn[]>().notNull().default([]),
		/** The automation run this message is the result of, posted in the automation's feed. */
		runId: uuid("run_id").references(() => automationRun.id, {
			onDelete: "set null",
		}),
		/** The message this one quotes and answers, always in the same chat. */
		replyToMessageId: uuid("reply_to_message_id").references((): AnyPgColumn => message.id, {
			onDelete: "set null",
		}),
		createdAt: stamp("created_at"),
	},
	(table) => [
		check(
			"message_one_author",
			sql`num_nonnulls(${table.authorMemberId}, ${table.authorBotId}, ${table.automationTrigger}) = 1`,
		),
		index("message_chat_created_at_idx").on(table.chatId, table.createdAt),
		index("message_author_chat_created_at_idx").on(
			table.authorMemberId,
			table.chatId,
			table.createdAt.desc(),
		),
		index("message_mention_trigram_idx")
			.using("gin", table.content.op("gin_trgm_ops"))
			.where(
				sql`${table.content} like '%@%' and ${table.content} <> '' and ${table.status} <> 'writing'`,
			),
		// A turn's reply, found by its turn on every write the turn makes while it runs.
		index("message_turn_idx").on(table.turnId).where(sql`${table.turnId} is not null`),
		uniqueIndex("message_retry_idx")
			.on(table.chatId, table.authorMemberId, table.retryKey)
			.where(sql`${table.retryKey} is not null`),
		// A run's result is posted once, in its automation's feed.
		uniqueIndex("message_run_idx").on(table.runId).where(sql`${table.runId} is not null`),
		// What a bot's search_history tool matches against. Stemmed so "hotels"
		// finds "hotel"; unstemmed as well, so a word the English rules drop or
		// change (German "was", French "hôtels") still matches as written; and
		// by trigram, a substring match that works in any script, including
		// languages written without spaces between words. Only complete messages
		// are searched, so only they are indexed: a reply being written rewrites its
		// content every second, and would otherwise re-index it each time.
		index("message_content_search_idx")
			.using("gin", sql`to_tsvector('english', ${table.content})`)
			.where(sql`${table.status} = 'complete'`),
		index("message_content_simple_search_idx")
			.using("gin", sql`to_tsvector('simple', ${table.content})`)
			.where(sql`${table.status} = 'complete'`),
		index("message_content_trigram_idx")
			.using("gin", table.content.op("gin_trgm_ops"))
			.where(sql`${table.status} = 'complete'`),
	],
);

/**
 * A member's follow-ups stay out of chat history until their turn. The id
 * becomes the message id on delivery. Only the oldest entry tracks the
 * replies the queue waits for. If its list is empty the queue is paused.
 */
export const queuedMessage = pgTable(
	"queued_message",
	{
		id: primaryKey(),
		chatId: uuid("chat_id")
			.notNull()
			.references(() => chat.id, { onDelete: "cascade" }),
		authorMemberId: uuid("author_member_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		retryKey: uuid("retry_key").notNull(),
		content: text("content").notNull(),
		timeZone: text("time_zone"),
		replyToMessageId: uuid("reply_to_message_id").references(() => message.id, {
			onDelete: "set null",
		}),
		/** Reject stale edits from another tab without depending on event delivery. */
		revision: integer("revision").notNull().default(1),
		/** Never silently redirect a queued message when the project's bots change. */
		botIds: uuid("bot_ids").array().notNull(),
		/** Keys of the turn workflows the oldest entry waits for. */
		waitingFor: text("waiting_for").array().notNull(),
		createdAt: stamp("created_at"),
	},
	(table) => [
		uniqueIndex("queued_message_retry_idx").on(table.chatId, table.authorMemberId, table.retryKey),
	],
);

export type QueuedMessageRow = typeof queuedMessage.$inferSelect;

/**
 * One emoji reaction to a message, by a member or by a bot. Each adds each
 * emoji at most once. A bot reacts only with 👀, to a message it read on an
 * optional turn and chose not to answer.
 */
export const messageReaction = pgTable(
	"message_reaction",
	{
		id: primaryKey(),
		messageId: uuid("message_id")
			.notNull()
			.references(() => message.id, { onDelete: "cascade" }),
		memberId: uuid("member_id").references(() => user.id, { onDelete: "cascade" }),
		botId: uuid("bot_id").references(() => bot.id, { onDelete: "cascade" }),
		emoji: text("emoji").notNull(),
		createdAt: stamp("created_at"),
	},
	(table) => [
		check("message_reaction_one_reactor", sql`num_nonnulls(${table.memberId}, ${table.botId}) = 1`),
		index("message_reaction_message_idx").on(table.messageId),
		uniqueIndex("message_reaction_message_member_emoji_idx")
			.on(table.messageId, table.memberId, table.emoji)
			.where(sql`${table.memberId} is not null`),
		uniqueIndex("message_reaction_message_bot_emoji_idx")
			.on(table.messageId, table.botId, table.emoji)
			.where(sql`${table.botId} is not null`),
	],
);

/**
 * A message's parts as stored. A tool call is kept by reference: its output
 * lands on the `tool_call` row without rewriting the reply's parts. A file on
 * an automation run's posted result is kept whole: it names the version the
 * run wrote, which never changes.
 */
export type StoredMessagePart =
	| { type: "text"; text: string }
	| { type: "thinking"; step: number; text: string }
	| { type: "tool_call"; toolCallId: string }
	| { type: "written_file"; fileId: string; kind: WrittenFileKind; title: string; version: number };

/**
 * One call a bot's reply made to a tool: what it was given, what came back,
 * and where in the reply it happened. See `turns/tool-calls/store.ts`.
 *
 * `chat_id` is here as well as on the message so the table can be
 * filtered by chat without a join. `input` and `output` are truncated to
 * `MAX_STORED_JSON_CHARACTERS` before they are written; the model saw the
 * whole result.
 */
export const toolCall = pgTable(
	"tool_call",
	{
		id: primaryKey(),
		chatId: uuid("chat_id")
			.notNull()
			.references(() => chat.id, { onDelete: "cascade" }),
		/** The reply the call was made in. */
		messageId: uuid("message_id")
			.notNull()
			.references(() => message.id, { onDelete: "cascade" }),
		turnId: uuid("turn_id")
			.notNull()
			.references(() => turn.id, { onDelete: "cascade" }),
		tool: text("tool").notNull(),
		/**
		 * The step of its turn that made the call, counted from 0; none for a
		 * call made before turns took one model request a step.
		 */
		step: integer("step"),
		/** The model's id for the call, which its step's tool result answers. */
		sdkToolCallId: text("sdk_tool_call_id"),
		/**
		 * The execution of its turn that last sent the call (see
		 * `turn.execution_number`): a call that changes nothing may be sent again
		 * by a newer execution resuming the turn, once each.
		 */
		sentInExecution: integer("sent_in_execution"),
		approvalId: text("approval_id"),
		approvalStatus: text("approval_status").$type<ToolApprovalStatus>(),
		approvalClosedBecause: text("approval_closed_because").$type<ApprovalClosureReason>(),
		approvalReason: text("approval_reason"),
		approvalComputerProjectId: uuid("approval_computer_project_id"),
		approvalConnectorAccess: text("approval_connector_access").$type<"allow" | "ask">(),
		approvalAskedAt: timestamp("approval_asked_at", { withTimezone: true }),
		/**
		 * What the call's names and ids stood for when its approval was asked,
		 * such as the bot a brief's handle named or the computer a command runs
		 * on, by name; an allowed call whose names now stand for others needs
		 * approving again. Null for a call whose tool resolves nothing.
		 */
		approvalResolvedTargets: jsonb("approval_resolved_targets").$type<ResolvedTargets>(),
		decidedById: uuid("decided_by_id").references(() => user.id, { onDelete: "set null" }),
		decidedAt: timestamp("decided_at", { withTimezone: true }),
		connectorId: uuid("connector_id"),
		/** False until a connector write reaches dispatch. Older calls have no marker. */
		connectorWriteDispatched: boolean("connector_write_dispatched"),
		connectorRevision: integer("connector_revision"),
		remoteToolName: text("remote_tool_name"),
		/** The complete input used for continuation; `input` below is display-bounded. */
		executionInput: jsonb("execution_input").$type<JsonValue>(),
		input: jsonb("input").$type<JsonValue>().notNull(),
		output: jsonb("output").$type<JsonValue>(),
		/**
		 * What a file write did, committed with the file's change before the loop
		 * records its outcome: a version written, or a change to a live document
		 * or a deck that wrote none.
		 */
		writtenFileReceipt: jsonb("written_file_receipt").$type<FileWriteOutcome>(),
		status: text("status").$type<ToolCallStatus>().notNull().default("running"),
		error: text("error").$type<UserText>(),
		/** Whether the tool may have changed something at the other end. */
		writeOrDelete: boolean("write_or_delete").notNull().default(false),
		/** Where in the reply's text the call was made. */
		atOffset: integer("at_offset").notNull(),
		startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
		finishedAt: timestamp("finished_at", { withTimezone: true }),
		createdAt: stamp("created_at"),
		updatedAt: updatedStamp("updated_at"),
	},
	(table) => [
		index("tool_call_message_idx").on(table.messageId),
		index("tool_call_turn_idx").on(table.turnId),
		index("tool_call_pending_approval_age_idx")
			.on(sql`coalesce(${table.approvalAskedAt}, ${table.startedAt})`)
			.where(sql`${table.approvalStatus} = 'pending'`),
		// A call is recorded as sent before it is sent, once: an execution that
		// finds it recorded already doesn't send it again.
		uniqueIndex("tool_call_step_call_idx").on(table.turnId, table.step, table.sdkToolCallId),
		// A call made before steps were recorded keeps the key it had: its turn
		// and the model's id for it.
		uniqueIndex("tool_call_unstepped_call_idx")
			.on(table.turnId, table.sdkToolCallId)
			.where(sql`${table.step} is null`),
		uniqueIndex("tool_call_approval_idx").on(table.approvalId),
	],
);

export type ToolCallRow = typeof toolCall.$inferSelect;

/**
 * What a bot reads in place of a long chat's older messages, written by the
 * Compaction bot. The bot reads `condensed`, then every message from `keptFrom` on word
 * for word. The condensed account covers the messages from `historyStartsAt` to `keptFrom`;
 * anything earlier is left out, and the bot searches for it when it needs it.
 */
export const chatCompaction = pgTable("compaction", {
	chatId: uuid("chat_id")
		.primaryKey()
		.references(() => chat.id, { onDelete: "cascade" }),
	condensed: text("condensed").notNull(),
	historyStartsAt: timestamp("history_starts_at", { withTimezone: true }).notNull(),
	keptFrom: timestamp("kept_from", { withTimezone: true }).notNull(),
	updatedAt: updatedStamp("updated_at"),
});

/** A reply becomes readable when its turn finishes. Other messages are posted fully formed. */
export const messageFinishedAt = sql`greatest(${message.createdAt}, ${turn.finishedAt})`;

/**
 * A member's read cursor in a chat: every message finished up to
 * `readThrough` has been on their screen. No row means they never opened it.
 *
 * Timestamps can precede commit. A post stamped before the newest item
 * read can commit afterward and count as read. The same applies to a reply
 * the cursor passed if its completion was stamped before the read but
 * committed afterward.
 */
export const readCursor = pgTable(
	"read_cursor",
	{
		id: primaryKey(),
		chatId: uuid("chat_id")
			.notNull()
			.references(() => chat.id, { onDelete: "cascade" }),
		memberId: uuid("member_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		readThrough: timestamp("read_through", { withTimezone: true }).notNull(),
		createdAt: stamp("created_at"),
		updatedAt: updatedStamp("updated_at"),
	},
	(table) => [uniqueIndex("read_cursor_member_chat_idx").on(table.memberId, table.chatId)],
);

/**
 * Every chat with what its kind table says about it, read as one
 * row: the shape most reads want. Columns a kind does not have are null. The
 * kind tables stay the only place each fact is written.
 */
export const placedChat = pgView("placed_chat", {
	id: uuid("id").notNull(),
	workspaceId: uuid("workspace_id").notNull(),
	kind: text("kind").$type<ChatKind>().notNull(),
	title: text("title").notNull(),
	createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
	/**
	 * The bot it is with: the bot whose default project a chat, an
	 * automation's feed or a run is in, or the system bot. Null in a project
	 * members made.
	 */
	botId: uuid("bot_id"),
	/** The project a chat, an automation's feed or a run is in: the automation's. */
	projectId: uuid("project_id"),
	/**
	 * The automation's feed on a run, or the chat's own id on a project's
	 * chat or an automation's feed.
	 * Null on a system bot's chat, which serves one rather than
	 * belonging to one.
	 */
	rootChatId: uuid("root_chat_id"),
	/** What it was opened under: the chat a system bot's serves. */
	parentChatId: uuid("parent_chat_id"),
	/** Who started a project's chat. */
	startedById: uuid("started_by_id"),
	systemBotKey: text("system_bot_key").$type<SystemBotKey>(),
	resolvedAt: timestamp("resolved_at", { withTimezone: true }),
	/** On an automation's feed: the automation. */
	automationId: uuid("automation_id"),
}).as(sql`select
	c.id, c.workspace_id, c.kind, c.title, c.created_at, c.updated_at,
	coalesce(p.default_of_bot_id, sc.bot_id) as bot_id,
	p.id as project_id,
	case c.kind
		when 'run' then rf.chat_id
		when 'system_chat' then null
		else c.id
	end as root_chat_id,
	sc.served_chat_id as parent_chat_id,
	cc.started_by_id,
	sc.system_bot_key,
	cc.resolved_at,
	f.automation_id
from ${chat} c
left join ${projectChat} cc on cc.chat_id = c.id
left join ${automationRun} r on r.chat_id = c.id
left join ${automationFeed} rf on rf.automation_id = r.automation_id
left join ${automationFeed} f on f.chat_id = c.id
left join ${automation} a on a.id = coalesce(r.automation_id, f.automation_id)
left join ${project} p on p.id = coalesce(cc.project_id, a.project_id)
left join ${systemChat} sc on sc.chat_id = c.id`);

export type ChatRow = typeof chat.$inferSelect;
export type PlacedChatRow = typeof placedChat.$inferSelect;
export type AutomationRow = typeof automation.$inferSelect;
export type AutomationTriggerRow = typeof automationTrigger.$inferSelect;
/** What a trigger is, by kind: a trigger as the API shows it, without what the row keeps apart. */
export type AutomationTriggerSettings = AutomationTrigger extends infer T
	? T extends AutomationTrigger
		? Omit<T, "id" | "nextScheduledAt" | "secretStatus">
		: never
	: never;
export type RunRow = typeof automationRun.$inferSelect;
export type MessageRow = typeof message.$inferSelect;
