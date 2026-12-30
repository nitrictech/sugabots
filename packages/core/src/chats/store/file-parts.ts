import type { FilePart } from "@sugabots/contracts";
import { asc, inArray } from "drizzle-orm";
import { Effect } from "effect";
import type { Executor } from "../../database/database.ts";
import { type ChatFileRow, chatFile } from "../../database/schema.ts";

/**
 * Reading the files attached to messages back into the parts the API hands
 * out. A message does not list its files: each attached `chat_file` row names
 * its message. Writing them is `files/chat-file-store.ts`.
 */

/** The columns a file part is read from, for a relational query. */
export const fileColumns = { id: true, name: true, contentType: true, size: true } as const;

/** Files in the order chosen by the sender, before or after posting. */
export const orderedFiles = { columns: fileColumns, orderBy: { position: "asc" } } as const;

/** An attached file, read with {@link fileColumns}. */
export type AttachedFileRow = Pick<ChatFileRow, keyof typeof fileColumns>;

export function toFilePart({ id, name, contentType, size }: AttachedFileRow): FilePart {
	return { type: "file", id, name, contentType, size };
}

/** The files on each of these messages, in their order on it, by message id. */
export const loadFileParts = Effect.fn("FileParts.loadFileParts")(function* (
	db: Executor,
	messageIds: readonly string[],
) {
	const byMessage = new Map<string, FilePart[]>();
	if (messageIds.length === 0) {
		return byMessage;
	}
	const rows = yield* db
		.select({
			messageId: chatFile.messageId,
			id: chatFile.id,
			name: chatFile.name,
			contentType: chatFile.contentType,
			size: chatFile.size,
		})
		.from(chatFile)
		.where(inArray(chatFile.messageId, [...messageIds]))
		.orderBy(asc(chatFile.position));
	for (const { messageId, ...row } of rows) {
		if (messageId === null) continue;
		byMessage.set(messageId, [...(byMessage.get(messageId) ?? []), toFilePart(row)]);
	}
	return byMessage;
});
