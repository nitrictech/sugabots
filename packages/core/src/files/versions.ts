import { createHash } from "node:crypto";
import { Effect, Stream } from "effect";
import { BlobStore } from "../blob-store/blob-store.ts";

/*
 * Where a written file's versions are kept, for the files service, which
 * writes and reads them, and the live documents, which start from the latest.
 */

/** Under the file's folder, `files/<fileId>`, which the `file_blob_deletion` trigger queues for deletion with the file. */
export function versionKey(fileId: string, versionId: string): BlobStore.Key {
	return BlobStore.key("files", fileId, "versions", versionId);
}

/**
 * The text of the file `fileId`'s version `versionId`. A version's row is
 * never without its blob, as a write puts the blob first. A store that can't
 * be reached is an infrastructure fault, which a member's request answers as
 * a server error and a bot's tool as a failed call.
 */
export const versionContent = (blobs: BlobStore.Interface, fileId: string, versionId: string) =>
	Effect.gen(function* () {
		const stored = yield* blobs.get(versionKey(fileId, versionId));
		return yield* Stream.mkString(Stream.decodeText(stored.stream));
	}).pipe(Effect.orDie);

export const contentRevision = (content: string) =>
	createHash("sha256").update(content).digest("hex");
