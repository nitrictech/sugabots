import { Effect, Stream } from "effect";
import { BlobStore } from "../blob-store/blob-store.ts";
import { BlobDeletions } from "../blob-store/deletions.ts";

export const versionKey = (collection: "files" | "skills", id: string, versionId: string) =>
	BlobStore.key(collection, id, "versions", versionId);

export const nextVersion = <E>(
	currentVersion: number,
	baseVersion: number,
	stale: (currentVersion: number) => E,
): Effect.Effect<number, E> =>
	currentVersion === baseVersion
		? Effect.succeed(baseVersion + 1)
		: Effect.fail(stale(currentVersion));

export const withStagedVersion = <A, E, R>(
	blobs: BlobStore.Interface,
	key: BlobStore.Key,
	write: (
		staged: BlobDeletions.Staged,
		store: StoreContent,
	) => Effect.Effect<{ receipt: A; usedContent: boolean }, E, R>,
) =>
	Effect.gen(function* () {
		const staged = yield* BlobDeletions.stage(key);
		return yield* storeAndRecord(blobs, key, (store) => write(staged, store));
	});

export const versionContent = (blobs: BlobStore.Interface, key: BlobStore.Key) =>
	Effect.gen(function* () {
		const stored = yield* blobs.get(key);
		return yield* Stream.mkString(Stream.decodeText(stored.stream));
	}).pipe(Effect.orDie);

/** Stores a version's content under the key `storeAndRecord` was given. */
export type StoreContent = (
	contentType: string,
	content: string,
) => Effect.Effect<{ size: number }>;

/**
 * Runs `write`, which stores a version's content with the `store` it is
 * given and records the version, and deletes the content unless `write`
 * succeeds having used it. Only `store` can be interrupted: once the content
 * is stored, `write` runs to its end, so an interrupt that arrives while its
 * transaction commits can't delete content the committed version holds.
 */
const storeAndRecord = <A, E, R>(
	blobs: BlobStore.Interface,
	key: BlobStore.Key,
	write: (store: StoreContent) => Effect.Effect<{ receipt: A; usedContent: boolean }, E, R>,
): Effect.Effect<A, E, R> => {
	const discard = blobs.delete(key).pipe(Effect.ignore);
	return Effect.uninterruptibleMask((restore) =>
		Effect.gen(function* () {
			const { receipt, usedContent } = yield* write((contentType, content) =>
				restore(
					blobs.put(key, {
						stream: Stream.succeed(new TextEncoder().encode(content)),
						contentType,
					}),
				).pipe(Effect.orDie),
			);
			if (!usedContent) yield* discard;
			return receipt;
		}).pipe(Effect.onError(() => discard)),
	);
};
