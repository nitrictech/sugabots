import { messageAuthorName } from "@sugabots/contracts";
import { and, desc, eq, gte, sql } from "drizzle-orm";
import { Effect } from "effect";
import type { Executor } from "../../database/database.ts";
import { bot, message, placedChat, user } from "../../database/schema.ts";
import { among } from "../../database/sql.ts";
import { messageTextWithPlacedParts } from "./message-text.ts";
import {
	chatWorkspace,
	participantColumns,
	quotedMessageColumns,
	toMessage,
	toReplyTo,
	withReplyTo,
} from "./participants.ts";
import { loadPlacedParts } from "./placed-parts.ts";

/**
 * What a system bot that works on a chat after a reply, such as the
 * Compaction bot, reads: the chat it works on, and its transcript. It
 * keeps its own turns in a system chat that `ChatStore`
 * opens.
 */

/** The chat a system bot works on, as much of it as preparing that work needs. */
interface SystemBotScope {
	source: { id: string; createdAt: Date };
	chatId: string;
	workspaceId: string;
	chatTitle: string;
	/** The model of the bot whose reply asked for this work, which reads the chat next. */
	botModel: string | null;
}

/** One message of a transcript, as a system bot reads it. */
export interface TranscriptEntry {
	author: string;
	kind: "member" | "bot";
	content: string;
}

/**
 * The chat, if it still exists and still has the source message and
 * the bot whose reply asked for this work.
 */
export const loadSystemBotScope = Effect.fn("SystemBotChats.loadSystemBotScope")(function* (
	db: Executor,
	request: { chatId: string; botId: string; sourceMessageId: string },
) {
	const [row] = yield* db
		.select({
			chatId: placedChat.id,
			source: { id: message.id, createdAt: message.createdAt },
			workspaceId: placedChat.workspaceId,
			chatTitle: placedChat.title,
			botModel: bot.model,
		})
		.from(placedChat)
		// The bot whose reply triggered the work, whose model is read: in a
		// chat with several bots it need not be the chat's.
		.innerJoin(bot, eq(bot.id, request.botId))
		.innerJoin(
			message,
			and(
				eq(message.id, request.sourceMessageId),
				eq(message.chatId, placedChat.id),
				eq(message.status, "complete"),
			),
		)
		.where(eq(placedChat.id, request.chatId))
		.limit(1);
	return row satisfies SystemBotScope | undefined;
});

/**
 * One page of the transcript, newest first. Keep empty entries too, since
 * the message a waiting turn answers can itself have nothing to read.
 */
export const loadTranscriptPage = Effect.fn("SystemBotChats.loadTranscriptPage")(function* (
	db: Executor,
	chatId: string,
	{
		from,
		end,
		limit,
	}: {
		from?: Date;
		end: { createdAt: Date; id: string; inclusive: boolean };
		limit: number;
	},
) {
	const comparison = end.inclusive ? sql`<=` : sql`<`;
	const rows = yield* db
		.select({
			message,
			...participantColumns,
		})
		.from(message)
		.leftJoin(user, eq(user.id, message.authorMemberId))
		.leftJoin(bot, eq(bot.id, message.authorBotId))
		.where(
			and(
				eq(message.chatId, chatId),
				eq(message.status, "complete"),
				from ? gte(message.createdAt, from) : undefined,
				sql`(${message.createdAt}, ${message.id}) ${comparison} (${end.createdAt.getTime()}, ${end.id})`,
			),
		)
		.orderBy(desc(message.createdAt), desc(message.id))
		.limit(limit);
	if (rows.length === 0) return [];
	const placed = yield* loadPlacedParts(
		db,
		rows.map(({ message: row }) => row.id),
	);
	const quotedIds = rows.flatMap(({ message: row }) =>
		row.replyToMessageId ? [row.replyToMessageId] : [],
	);
	const quoted =
		quotedIds.length === 0
			? []
			: yield* db.query.message.findMany({
					where: { RAW: (quotedRow) => among(quotedRow.id, quotedIds) },
					...quotedMessageColumns(chatWorkspace(chatId)),
				});
	const quotedById = new Map(quoted.map((row) => [row.id, toReplyTo(row)]));
	return rows.map(({ message: row, ...author }) => {
		const hydrated = withReplyTo(
			toMessage(row, author, placed(row.id)),
			row.replyToMessageId ? quotedById.get(row.replyToMessageId) : undefined,
		);
		const content = messageTextWithPlacedParts(hydrated);
		const entry: TranscriptEntry | undefined = content
			? {
					author: messageAuthorName(hydrated.author),
					kind: hydrated.author.kind === "member" ? "member" : "bot",
					content,
				}
			: undefined;
		return { id: row.id, createdAt: row.createdAt, entry };
	});
});
