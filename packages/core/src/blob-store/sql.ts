import { index, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { primaryKey, stamp } from "../database/sql.ts";
import type { BlobStore } from "./blob-store.ts";

/**
 * Blobs to delete from the blob store, which `deletions.ts` works through. A
 * row is written in the same transaction as whatever made the blobs
 * unreachable, so the work survives a crash and is never queued for a delete
 * that rolled back.
 *
 * Triggers queue file folders, original uploads, abandoned drafts and long
 * tool results individually. A chat folder can contain original versions
 * whose files outlive the chat.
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
		 * claimed it, after the lease ends. The worker releases the transaction
		 * before calling the store. A stopped worker's claim can be retried.
		 */
		dueAt: stamp("due_at"),
	},
	(table) => [index("blob_deletion_due_idx").on(table.dueAt, table.id)],
);
