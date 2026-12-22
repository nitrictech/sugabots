export * as BlobDeletions from "./deletions.ts";

import { and, asc, eq, inArray, lte, min } from "drizzle-orm";
import { DateTime, Duration, Effect } from "effect";
import { type Database, query, Transaction, writtenRow } from "../database/database.ts";
import { blobDeletion } from "../database/schema.ts";
import { BlobStore } from "./blob-store.ts";

/** How many queued prefixes one sweep takes at most, which bounds the store calls it makes. */
const SWEEP_SIZE = 50;

/**
 * How long a sweep has the prefixes it claimed to itself, after which another
 * takes them up: one that stopped part-way leaves them to come due again.
 */
const CLAIM_LEASE = Duration.minutes(5);

/** What a sweep leaves: when the next queued deletion is due, if any is queued. */
export interface Swept {
	readonly nextDueAt: Date | undefined;
}

/**
 * Deletes the blob stored under each of up to {@link SWEEP_SIZE} queued
 * prefixes that are due, and every blob under it, then its queue row, for an
 * alarm to run and set itself again for `nextDueAt`. One due now means more
 * were due than one sweep takes.
 *
 * The batch is claimed in one statement that moves each row's `due_at` past
 * {@link CLAIM_LEASE}, so no transaction stays open while the store deletes
 * and a sweep running meanwhile skips them. Each prefix's row goes once its
 * blobs have, unless it was claimed again meanwhile. A failure stops the
 * sweep; what it left is taken up again once its lease has passed, and
 * deleting a prefix whose blobs are already gone does nothing, so a retry is
 * harmless.
 */
export const sweep: Effect.Effect<Swept, BlobStore.Failure, Database | BlobStore.Service> =
	Effect.gen(function* () {
		const blobs = yield* BlobStore.Service;
		const now = yield* DateTime.now;
		const claimed = yield* query((db) =>
			db
				.update(blobDeletion)
				.set({ dueAt: DateTime.toDateUtc(DateTime.addDuration(now, CLAIM_LEASE)) })
				.where(
					inArray(
						blobDeletion.id,
						db
							.select({ id: blobDeletion.id })
							.from(blobDeletion)
							.where(lte(blobDeletion.dueAt, DateTime.toDateUtc(now)))
							.orderBy(asc(blobDeletion.dueAt), asc(blobDeletion.id))
							.limit(SWEEP_SIZE),
					),
				)
				.returning(),
		);
		yield* Effect.forEach(
			claimed,
			({ id, prefix, dueAt }) =>
				Effect.andThen(
					Effect.andThen(blobs.delete(prefix), blobs.deletePrefix(prefix)),
					query((db) =>
						db
							.delete(blobDeletion)
							.where(and(eq(blobDeletion.id, id), eq(blobDeletion.dueAt, dueAt))),
					),
				),
			{ discard: true },
		);
		const [next] = yield* query((db) =>
			db.select({ dueAt: min(blobDeletion.dueAt) }).from(blobDeletion),
		);
		return { nextDueAt: next?.dueAt ?? undefined };
	}).pipe(Effect.withSpan("BlobDeletions.sweep"));

/** How long a writer has to record a blob it staged before the queue deletes it. */
const STAGING_GRACE = Duration.hours(1);

/**
 * A blob a writer is storing, whose deletion was queued before any of its
 * bytes were, due once {@link STAGING_GRACE} has passed: bytes stored and
 * never recorded, by a writer that failed or a process that stopped, are
 * deleted all the same. The writer keeps it with {@link keepStaged}.
 */
export interface Staged {
	readonly deletionId: string;
	/** When the deletion is due, until a worker claims it by moving this on. */
	readonly dueAt: Date;
}

/** Queues the blob about to be stored under `key` for deletion, as {@link Staged} says. */
export const stage = (key: BlobStore.Key): Effect.Effect<Staged, never, Database> =>
	Effect.gen(function* () {
		const now = yield* DateTime.now;
		return yield* query((db) =>
			db
				.insert(blobDeletion)
				.values({
					prefix: key,
					dueAt: DateTime.toDateUtc(DateTime.addDuration(now, STAGING_GRACE)),
				})
				.returning({ deletionId: blobDeletion.id, dueAt: blobDeletion.dueAt }),
		).pipe(Effect.flatMap(writtenRow("blob_deletion")));
	});

/**
 * Keeps `staged`'s blob, in the transaction that records it, by forgetting
 * its queued deletion while no worker has claimed it. One claimed is a
 * defect: its writer was held up past its grace, and its bytes are, or soon
 * will be, gone, so recording them would leave a row without its blob.
 */
export const keepStaged = (staged: Staged): Effect.Effect<void, never, Database | Transaction> =>
	Effect.gen(function* () {
		yield* Transaction;
		const [kept] = yield* query((db) =>
			db
				.delete(blobDeletion)
				.where(and(eq(blobDeletion.id, staged.deletionId), eq(blobDeletion.dueAt, staged.dueAt)))
				.returning({ id: blobDeletion.id }),
		);
		if (!kept) {
			return yield* Effect.die(
				new Error("A staged blob's deletion was claimed before its writer recorded it"),
			);
		}
	});
