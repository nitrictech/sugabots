import type {
	AutomationRunNotifications,
	NotificationContent,
	NotificationLevel,
	QuietHours,
} from "@sugabots/contracts";
import { sql } from "drizzle-orm";
import {
	check,
	primaryKey as compositePrimaryKey,
	index,
	sqliteTable,
	text,
	uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { chat, toolCall } from "../chats/sql.ts";
import {
	boolean,
	json,
	primaryKey,
	stamp,
	timestamp,
	updatedStamp,
	uuid,
} from "../database/sql.ts";
import { bot, project, user } from "../workspaces/sql.ts";
import type { NotificationCause } from "./notifications.ts";

const notificationLevel = (name: string) => text(name).$type<NotificationLevel>();

const levelIsValid = (name: string, column: Parameters<typeof sql>[1]) =>
	check(name, sql`${column} in ('all', 'mentions', 'nothing')`);

/** What a member is notified about, once they have chosen. Without a row they get the defaults. */
export const notificationSettings = sqliteTable(
	"notification_settings",
	{
		memberId: uuid("member_id")
			.primaryKey()
			.references(() => user.id, { onDelete: "cascade" }),
		level: notificationLevel("level").notNull(),
		pausedUntil: timestamp("paused_until"),
		quietHours: json<QuietHours>("quiet_hours"),
		turnFailures: boolean("turn_failures").notNull().default(true),
		automationRuns: text("automation_runs")
			.$type<AutomationRunNotifications>()
			.notNull()
			.default("failures"),
		updatedAt: updatedStamp("updated_at"),
	},
	(table) => [
		levelIsValid("notification_settings_level_valid", table.level),
		check(
			"notification_settings_automation_runs_valid",
			sql`${table.automationRuns} in ('failures', 'all', 'none')`,
		),
	],
);

/**
 * What a member chose for one project or one bot: a level, in place of the one
 * above it, a mute until `mutedUntil`, or both.
 */
export const notificationOverride = sqliteTable(
	"notification_override",
	{
		id: primaryKey(),
		memberId: uuid("member_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		projectId: uuid("project_id").references(() => project.id, { onDelete: "cascade" }),
		botId: uuid("bot_id").references(() => bot.id, { onDelete: "cascade" }),
		level: notificationLevel("level"),
		mutedUntil: timestamp("muted_until"),
		updatedAt: updatedStamp("updated_at"),
	},
	(table) => [
		levelIsValid("notification_override_level_valid", table.level),
		check(
			"notification_override_chooses_something",
			sql`((${table.level} is not null) + (${table.mutedUntil} is not null)) > 0`,
		),
		check(
			"notification_override_one_place",
			sql`((${table.projectId} is not null) + (${table.botId} is not null)) = 1`,
		),
		uniqueIndex("notification_override_project_idx")
			.on(table.memberId, table.projectId)
			.where(sql`${table.projectId} is not null`),
		uniqueIndex("notification_override_bot_idx")
			.on(table.memberId, table.botId)
			.where(sql`${table.botId} is not null`),
	],
);

/**
 * Each notification sent to a member, once: recording it is what keeps it
 * from going twice, and it is sent once that record commits.
 */
export const notificationDelivery = sqliteTable(
	"notification_delivery",
	{
		chatId: uuid("chat_id")
			.notNull()
			.references(() => chat.id, { onDelete: "cascade" }),
		deliveryId: text("delivery_id").notNull(),
		memberId: uuid("member_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		notification: json<NotificationContent>("notification").notNull(),
		/**
		 * The call waiting for approval that this notification asks the member
		 * to decide, and the approval it asks for (`tool_call.approval_id`);
		 * both null for any other notification. They may still be told it only
		 * while that approval waits and they can decide it.
		 */
		approvalCallId: uuid("approval_call_id").references(() => toolCall.id, {
			onDelete: "cascade",
		}),
		approvalId: text("approval_id"),
		createdAt: stamp("created_at"),
		/** When it went to the member's tabs; null until then, so one that didn't is sent again. */
		sentAt: timestamp("sent_at"),
		/**
		 * Until when the sweep sending it again has it to itself: one whose
		 * sweep stopped, or failed to publish it, is sent again once this passes.
		 */
		claimedUntil: timestamp("claimed_until"),
	},
	(table) => [
		compositePrimaryKey({ columns: [table.chatId, table.deliveryId, table.memberId] }),
		index("notification_delivery_unsent_idx")
			.on(table.createdAt)
			.where(sql`${table.sentAt} is null`),
		index("notification_delivery_approval_call_idx").on(table.approvalCallId),
		check(
			"notification_delivery_approval_whole",
			sql`(${table.approvalCallId} is null) = (${table.approvalId} is null)`,
		),
	],
);

/**
 * A chat event's notifications, not yet all sent: written in the transaction
 * of the change that causes them, so a process that stops after it commits
 * leaves them to be sent, and deleted once they have been. `cause` is what
 * the event says about whom to notify.
 */
export const pendingNotification = sqliteTable(
	"pending_notification",
	{
		id: primaryKey(),
		chatId: uuid("chat_id")
			.notNull()
			.references(() => chat.id, { onDelete: "cascade" }),
		deliveryId: text("delivery_id").notNull(),
		cause: json<NotificationCause>("cause").notNull(),
		createdAt: stamp("created_at"),
		/** When the sweep next sends it: once whoever wrote it has had time to, then after each try. */
		dueAt: stamp("due_at"),
	},
	(table) => [
		index("pending_notification_chat_idx").on(table.chatId),
		index("pending_notification_due_idx").on(table.dueAt, table.id),
	],
);
