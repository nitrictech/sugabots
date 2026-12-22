import { type SQL, sql } from "drizzle-orm";
import { nowMs } from "../database/sql.ts";
import { message } from "./sql.ts";

/**
 * The `created_at` for a new message in `chatId`: its send time or a millisecond after
 * the chat's newest message if that is not earlier. Messages are ordered and
 * read up to by `(created_at, id)`, and the random bits of two ids made in the
 * same millisecond could put the later message first.
 */
export function nextMessageTime(chatId: string, sentAt?: number): SQL<Date> {
	return sql<Date>`max(${sentAt ?? nowMs}, coalesce(
		(select max(${message.createdAt}) from ${message} where ${message.chatId} = ${chatId}) + 1,
		0
	))`.mapWith(message.createdAt);
}
