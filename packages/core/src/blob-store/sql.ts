import { index, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { primaryKey, stamp } from "../database/sql.ts";
import type { BlobStore } from "./blob-store.ts";

/**
 * Blobs to delete from the blob store, which `deletions.ts` works through. A
 * row is written in the same transaction as whatever made the blobs
 * unreachable, so the work survives a crash and is never queued for a delete
 * that rolled back.
 *
 * Rows come from database triggers as well as from code: deleting a
 * `chat` or a `file` a bot wrote, however it happens, queues its
 * folder, and deleting a tool call's long result queues its blob (see
 * the `chat_blob_deletion`, `file_blob_deletion` and
 * `tool_call_long_result_blob_deletion` triggers in `bootstrap.ts`).
 */
export const blobDeletion = sqliteTable(
	"blob_deletion",
	{
		id: primaryKey(),
		/** The blob stored under this key, if any, and every blob under it, go. */
		prefix: text("prefix").$type<BlobStore.Key>().notNull(),
		queuedAt: stamp("queued_at"),
		/**
		 * When it is next worked on: at once when queued, then, once a worker has
		 * claimed it, after that worker's lease, so the store is never called with
		 * a row locked and one whose worker stopped is taken up again.
		 */
		dueAt: stamp("due_at"),
	},
	(table) => [index("blob_deletion_due_idx").on(table.dueAt, table.id)],
);
