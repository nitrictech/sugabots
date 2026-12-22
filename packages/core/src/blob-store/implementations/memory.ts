import { Effect, Stream } from "effect";
import { BlobStore } from "../blob-store.ts";

interface Stored {
	readonly bytes: Uint8Array;
	readonly contentType: string;
}

/**
 * Blobs in a map, for tests. Never fails with a `Failure`. `put` gathers a
 * blob whole before storing it, so a failed one leaves what was there.
 */
export const inMemory = (): BlobStore.Interface => {
	const blobs = new Map<BlobStore.Key, Stored>();
	const keysUnder = (prefix: BlobStore.Key) =>
		[...blobs.keys()].filter((key) => key.startsWith(`${prefix}/`)).sort();
	return {
		put: (key, { stream, contentType }) =>
			Effect.gen(function* () {
				const chunks = yield* Stream.runCollect(BlobStore.atMost(stream, BlobStore.MAX_SIZE));
				const bytes = new Uint8Array(Buffer.concat(chunks));
				blobs.set(key, { bytes, contentType });
				return { size: bytes.byteLength };
			}),
		get: (key) =>
			Effect.suspend(() => {
				const stored = blobs.get(key);
				if (!stored) return Effect.fail(new BlobStore.NotFound({ key }));
				return Effect.succeed({
					stream: Stream.succeed(stored.bytes),
					contentType: stored.contentType,
					size: stored.bytes.byteLength,
				});
			}),
		delete: (key) =>
			Effect.sync(() => {
				blobs.delete(key);
			}),
		list: (prefix) =>
			Effect.sync(() =>
				keysUnder(prefix).flatMap((key) => {
					const stored = blobs.get(key);
					return stored
						? [{ key, contentType: stored.contentType, size: stored.bytes.byteLength }]
						: [];
				}),
			),
		deletePrefix: (prefix) =>
			Effect.sync(() => {
				for (const key of keysUnder(prefix)) blobs.delete(key);
			}),
	};
};
