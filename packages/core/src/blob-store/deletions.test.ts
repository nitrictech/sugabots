import { eq } from "drizzle-orm";
import { Duration, Effect, type Layer } from "effect";
import { TestClock } from "effect/testing";
import { afterAll, describe, expect, it, onTestFinished } from "vitest";
import { blobDeletion } from "../database/schema.ts";
import { closeDatabase, onDatabase, runOnDatabase } from "../database/testing.ts";
import { unimplemented } from "../testing.ts";
import { BlobStore } from "./blob-store.ts";
import { BlobDeletions } from "./deletions.ts";

afterAll(closeDatabase);

describe("sweeping queued blob deletions", () => {
	/** A folder queued for deletion, as deleting what owns it queues it. */
	const queueFolder = async () => {
		const prefix = BlobStore.key("chats", crypto.randomUUID());
		await onDatabase((db) => db.insert(blobDeletion).values({ prefix, dueAt: new Date(0) }));
		return prefix;
	};
	const queued = (prefix: BlobStore.Key) =>
		onDatabase((db) => db.select().from(blobDeletion).where(eq(blobDeletion.prefix, prefix)));

	/** A store whose deletion of `held` waits until released, and deletes everything else at once. */
	const storeHolding = (held: BlobStore.Key) => {
		const started = Promise.withResolvers<void>();
		const released = Promise.withResolvers<void>();
		onTestFinished(() => released.resolve());
		const layer = unimplemented(BlobStore.Service, {
			delete: () => Effect.void,
			deletePrefix: (prefix) =>
				prefix === held
					? Effect.promise(() => {
							started.resolve();
							return released.promise;
						})
					: Effect.void,
		});
		return { layer, started: started.promise, release: () => released.resolve() };
	};
	const sweepWith = (store: Layer.Layer<BlobStore.Service>, now = Date.UTC(2026, 0, 1)) =>
		runOnDatabase(
			TestClock.setTime(now).pipe(
				Effect.andThen(BlobDeletions.sweep),
				Effect.provide([store, TestClock.layer()]),
			),
		);

	it("deletes a due folder's blobs, and the blob under its key, then forgets its row", async () => {
		const prefix = await queueFolder();
		const deleted: string[] = [];
		const store = unimplemented(BlobStore.Service, {
			delete: (key) => Effect.sync(() => deleted.push(`delete ${key}`)),
			deletePrefix: (key) => Effect.sync(() => deleted.push(`deletePrefix ${key}`)),
		});

		await sweepWith(store);

		expect(deleted).toEqual(expect.arrayContaining([`delete ${prefix}`, `deletePrefix ${prefix}`]));
		expect(await queued(prefix)).toEqual([]);
	});

	it("says when the next queued deletion is due, for the alarm to come back then", async () => {
		const now = Date.UTC(2026, 0, 1);
		const staged = await runOnDatabase(
			TestClock.setTime(now).pipe(
				Effect.andThen(BlobDeletions.stage(BlobStore.key("chats", crypto.randomUUID()))),
				Effect.provide(TestClock.layer()),
			),
		);
		const store = unimplemented(BlobStore.Service, {
			delete: () => Effect.void,
			deletePrefix: () => Effect.void,
		});

		const { nextDueAt } = await sweepWith(store, now);

		expect(nextDueAt?.getTime()).toBeLessThanOrEqual(staged.dueAt.getTime());
		expect(
			await onDatabase((db) =>
				db.select().from(blobDeletion).where(eq(blobDeletion.id, staged.deletionId)),
			),
		).toHaveLength(1);
	});

	it("takes over a folder only after its claim expires and leaves the new claim intact", async () => {
		const prefix = await queueFolder();
		const first = storeHolding(prefix);
		const working = sweepWith(first.layer);
		const second = storeHolding(prefix);
		let takingOver: Promise<unknown> | undefined;
		try {
			await Promise.race([
				first.started,
				working.then(() => {
					throw new Error("The sweep did not claim the folder");
				}),
			]);
			takingOver = sweepWith(second.layer);
			expect(
				await Promise.race([
					second.started.then(() => "deleted"),
					takingOver.then(() => "skipped"),
				]),
			).toBe("skipped");

			takingOver = sweepWith(
				second.layer,
				Date.UTC(2026, 0, 1) + Duration.toMillis(Duration.hours(1)),
			);
			await Promise.race([
				second.started,
				takingOver.then(() => {
					throw new Error("The expired claim was not taken over");
				}),
			]);
			first.release();
			await working;
			expect(await queued(prefix)).toHaveLength(1);
		} finally {
			first.release();
			second.release();
			await Promise.all([working, takingOver]);
		}
		expect(await queued(prefix)).toEqual([]);
	});
});
