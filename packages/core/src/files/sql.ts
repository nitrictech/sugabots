import type { WrittenFile, WrittenFileKind } from "@sugabots/contracts";
import { sql } from "drizzle-orm";
import {
	boolean,
	bytea,
	check,
	index,
	integer,
	pgTable,
	text,
	uniqueIndex,
	uuid,
} from "drizzle-orm/pg-core";
import { chat, message, toolCall } from "../chats/sql.ts";
import { primaryKey, stamp, updatedStamp } from "../database/sql.ts";
import { bot, member, project } from "../workspaces/sql.ts";

/**
 * A written file belongs to its project and outlives the chat it was made in,
 * if any. A bot's own files belong to its default project.
 *
 * Its content is in `file_version`, in the blob store under `files/<fileId>`
 * (see `files.ts`), which the `file_blob_deletion` trigger queues for deletion
 * with the file. `currentVersion` is the number of the latest version, and a
 * write names the version it started from so a stale write is refused rather
 * than overwriting a newer one.
 */
export const file = pgTable(
	"file",
	{
		id: primaryKey(),
		projectId: uuid("project_id")
			.notNull()
			.references(() => project.id, { onDelete: "cascade" }),
		/**
		 * The chat it was made in, a project's chat, an automation's feed or a
		 * run, until that chat goes.
		 */
		createdInChatId: uuid("created_in_chat_id").references(() => chat.id, {
			onDelete: "set null",
		}),
		/**
		 * Checked by `writtenFileKindSchema` where files are written rather than
		 * by the database, so a new kind needs no migration.
		 */
		kind: text("kind").$type<WrittenFileKind>().notNull(),
		title: text("title").notNull(),
		titleFollowsContent: boolean("title_follows_content").notNull().default(false),
		/** Kept unset when the bot goes, so the file survives it. */
		createdByBotId: uuid("created_by_bot_id").references(() => bot.id, {
			onDelete: "set null",
		}),
		createdByMemberId: uuid("created_by_member_id").references(() => member.id, {
			onDelete: "set null",
		}),
		/** The number of its latest version, counting from 1. */
		currentVersion: integer("current_version").notNull(),
		/**
		 * The outside event that started the run it was made in, if one did,
		 * which members are told of before its page loads. Kept here, as the
		 * run may go before the file does. Set from the run's trigger where
		 * files are written rather than checked by the database, so a new
		 * outside trigger needs no migration.
		 */
		outsideRun: text("outside_run").$type<NonNullable<WrittenFile["outsideRun"]>>(),
		createdAt: stamp("created_at"),
		updatedAt: updatedStamp("updated_at"),
	},
	(table) => [
		index("file_project_updated_at_idx").on(table.projectId, table.updatedAt),
		index("file_created_in_chat_idx").on(table.createdInChatId),
	],
);

export type FileRow = typeof file.$inferSelect;

/**
 * One version of a written file, numbered from 1. Its content is in the blob
 * store under `files/<fileId>/versions/<id>` (see `files.ts`).
 */
export const fileVersion = pgTable(
	"file_version",
	{
		id: primaryKey(),
		fileId: uuid("file_id")
			.notNull()
			.references(() => file.id, { onDelete: "cascade" }),
		number: integer("number").notNull(),
		contentType: text("content_type").notNull(),
		/** In bytes. */
		size: integer("size").notNull(),
		authorBotId: uuid("author_bot_id").references(() => bot.id, { onDelete: "set null" }),
		authorMemberId: uuid("author_member_id").references(() => member.id, { onDelete: "set null" }),
		createdAt: stamp("created_at"),
	},
	(table) => [uniqueIndex("file_version_number_idx").on(table.fileId, table.number)],
);

export type FileVersionRow = typeof fileVersion.$inferSelect;

export const fileEditRequest = pgTable(
	"file_edit_request",
	{
		messageId: uuid("message_id")
			.primaryKey()
			.references(() => message.id, { onDelete: "cascade" }),
		fileId: uuid("file_id")
			.notNull()
			.references(() => file.id, { onDelete: "cascade" }),
		botId: uuid("bot_id")
			.notNull()
			.references(() => bot.id, { onDelete: "cascade" }),
		instruction: text("instruction").notNull(),
	},
	(table) => [index("file_edit_request_file_idx").on(table.fileId)],
);

export const fileLiveState = pgTable("file_live_state", {
	fileId: uuid("file_id")
		.primaryKey()
		.references(() => file.id, { onDelete: "cascade" }),
	state: bytea("state").notNull(),
});

/**
 * Who attached a chat file:
 * - `attachment`: a member, to a message, unsent until that message is.
 * - `bot_attachment`: a bot, to its reply.
 */
export type ChatFileKind = "attachment" | "bot_attachment";

/**
 * A file attached to a message. Files uploaded before the chat exists keep
 * their own blob key even after the first message gives them a chat.
 */
export const chatFile = pgTable(
	"chat_file",
	{
		id: primaryKey(),
		chatId: uuid("chat_id").references(() => chat.id, { onDelete: "cascade" }),
		/** The project this file was uploaded to before starting a chat, if any. */
		uploadProjectId: uuid("upload_project_id").references(() => project.id, {
			onDelete: "cascade",
		}),
		kind: text("kind").$type<ChatFileKind>().notNull(),
		/** As the member's computer had it, or as the bot gave it. */
		name: text("name").notNull(),
		contentType: text("content_type").notNull(),
		/** In bytes. */
		size: integer("size").notNull(),
		/** For an attachment: who uploaded it, the only one who may send it while it is unsent. */
		uploaderId: uuid("uploader_id").references(() => member.id, { onDelete: "set null" }),
		/**
		 * The message it is on: for an attachment, unset until that message is
		 * sent; for a bot's attachment, the reply it was attached to.
		 */
		messageId: uuid("message_id").references(() => message.id, { onDelete: "cascade" }),
		/** Its place among the message's files, from 0, once it is on one. */
		position: integer("position"),
		createdAt: stamp("created_at"),
		updatedAt: updatedStamp("updated_at"),
	},
	(table) => [
		index("chat_file_chat_updated_at_idx").on(table.chatId, table.updatedAt),
		index("chat_file_upload_project_idx")
			.on(table.uploadProjectId, table.uploaderId)
			.where(sql`${table.uploadProjectId} is not null`),
		check(
			"chat_file_destination_valid",
			sql`case
			when ${table.uploadProjectId} is null then ${table.chatId} is not null
			else ${table.kind} = 'attachment' and (${table.chatId} is null) = (${table.messageId} is null)
		end`,
		),
		index("chat_file_message_idx").on(table.messageId),
		index("chat_file_name_trigram_idx")
			.using("gin", table.name.op("gin_trgm_ops"))
			.where(sql`${table.messageId} is not null`),
		check("chat_file_kind_valid", sql`${table.kind} in ('attachment', 'bot_attachment')`),
		check(
			"chat_file_source_valid",
			sql`case ${table.kind}
				when 'attachment' then (${table.messageId} is null) = (${table.position} is null)
				else ${table.uploaderId} is null and ${table.messageId} is not null
					and ${table.position} is not null
			end`,
		),
	],
);

export type ChatFileRow = typeof chatFile.$inferSelect;

/** An attachment whose message is not sent yet, which only its uploader knows of. */
export const unsentAttachment = sql`(${chatFile.kind} = 'attachment' and ${chatFile.messageId} is null)`;

/**
 * A tool call's result too long to give the model whole, kept as one blob in
 * its chat's folder (see `chat-file-store.ts`) for the bot to read on: only
 * such results are here, while every call's result is in `tool_call.output`.
 * One too large to keep keeps only its start. Its row goes with its call, as
 * when the reply that made the call starts again or the bot stays silent, and
 * the `tool_call_long_result_blob_deletion` trigger then queues its blob for
 * deletion, or leaves it to the chat's folder when the chat goes too.
 */
export const toolCallLongResult = pgTable(
	"tool_call_long_result",
	{
		id: primaryKey(),
		/** The call's chat, whose folder keeps the result. */
		chatId: uuid("chat_id")
			.notNull()
			.references(() => chat.id, { onDelete: "cascade" }),
		toolCallId: uuid("tool_call_id")
			.notNull()
			.references(() => toolCall.id, { onDelete: "cascade" }),
		contentType: text("content_type").notNull(),
		/** In bytes. */
		size: integer("size").notNull(),
		createdAt: stamp("created_at"),
	},
	(table) => [
		index("tool_call_long_result_chat_idx").on(table.chatId),
		index("tool_call_long_result_tool_call_idx").on(table.toolCallId),
	],
);
