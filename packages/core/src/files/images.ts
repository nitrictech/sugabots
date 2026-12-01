export * as FileImages from "./images.ts";

import { createHash } from "node:crypto";
import {
	type FileImageType,
	imageTypeOf,
	LIVE_FILE_KINDS,
	MAX_FILE_IMAGE_BYTES,
	MAX_FILE_IMAGES_BYTES,
} from "@sugabots/contracts";
import type { ChatFileNotFound } from "@sugabots/contracts/errors/chat-reads";
import { FileTooLarge, type UploadInterrupted } from "@sugabots/contracts/errors/chats";
import {
	FileImageNotFound,
	FileImageNotOfType,
	FileImagesFull,
} from "@sugabots/contracts/errors/files";
import { ResourceHidden } from "@sugabots/contracts/errors/proofs";
import { type FileImageIds, fileImageIds } from "@sugabots/contracts/http";
import { eq } from "drizzle-orm";
import { Context, Effect, Layer, Stream } from "effect";
import { BlobStore } from "../blob-store/blob-store.ts";
import { query, serviceOperations } from "../database/database.ts";
import { file } from "../database/schema.ts";
import type { CanChangeFile } from "../proofs/can-change-file.ts";
import type { CanEditFile } from "../proofs/can-edit-file.ts";
import type { ReachesFile } from "../proofs/reaches-file.ts";
import { processLayer, Tier } from "../tiers.ts";
import { ChatFileStore } from "./chat-file-store.ts";

/**
 * The images a file members edit live keeps, to show in it. Each is kept in
 * the blob store under the file's folder, `files/<fileId>/images/<imageId>`,
 * which the `file_blob_deletion` trigger queues for deletion with the file.
 * An image's id is the SHA-256 of its bytes, in hex, so the same image kept
 * twice is kept once. Whoever may edit the file keeps one, and whoever
 * reaches it reads them. The blob store failing to keep or open an image is
 * the server's fault, not the member's: a defect.
 */
export interface Interface {
	/**
	 * Keeps `image.stream` as an image of `image.type` for the file `canEdit`
	 * is about, and answers the ids it is addressed by. Keeping nothing, fails
	 * with `ResourceHidden` for a file of a kind members don't edit live, with
	 * `FileTooLarge` past `MAX_FILE_IMAGE_BYTES` or what the blob store keeps,
	 * with `FileImageNotOfType` when its bytes aren't an image of
	 * `image.type`, with `FileImagesFull` when the file's images would come to
	 * more than `MAX_FILE_IMAGES_BYTES`, and with `UploadInterrupted` when its
	 * bytes stop short. Images kept at the same moment may each pass that
	 * check, so it bounds them only roughly.
	 */
	readonly keep: <P, F>(
		canEdit: CanEditFile<P, F>,
		image: { type: FileImageType; stream: Stream.Stream<Uint8Array, UploadInterrupted> },
	) => Effect.Effect<
		FileImageIds,
		ResourceHidden | FileTooLarge | FileImageNotOfType | FileImagesFull | UploadInterrupted
	>;
	/** Reads and checks a posted image. The edit keeps its bytes only when it can use the image. */
	readonly prepareAttachment: <P, F>(
		canChange: CanChangeFile<P, F>,
		attachmentId: string,
	) => Effect.Effect<
		PreparedImage,
		ResourceHidden | ChatFileNotFound | FileTooLarge | FileImageNotOfType
	>;
	/**
	 * The image the file `reach` is about keeps under `imageId`. Fails with
	 * `ResourceHidden` for a file of a kind members don't edit live, and with
	 * `FileImageNotFound` when it keeps none under that id, as it keeps none
	 * under an id of no form an image's has. The stream fails with
	 * `FileImageNotFound` if the image is deleted, with its file, while it is
	 * read.
	 */
	readonly read: <P, F>(
		reach: ReachesFile<P, F>,
		imageId: string,
	) => Effect.Effect<KeptImage, ResourceHidden | FileImageNotFound>;
}

export class Service extends Context.Service<Service, Interface>()("@sugabots/core/FileImages") {
	declare readonly [Tier]: "process";
}

export const make = Effect.gen(function* () {
	const operation = yield* serviceOperations<Interface>("FileImages");
	const blobs = yield* BlobStore.Service;
	const chatFiles = yield* ChatFileStore.Service;

	/** `fileId`, when it names a file of a kind members edit live; hidden otherwise. */
	const liveFileId = (fileId: string) =>
		Effect.gen(function* () {
			const [row] = yield* query((db) =>
				db.select({ kind: file.kind }).from(file).where(eq(file.id, fileId)),
			);
			if (!row || !LIVE_KINDS.has(row.kind)) return yield* new ResourceHidden({ resource: "file" });
			return fileId;
		});

	const prepare = (fileId: string, type: FileImageType, bytes: Uint8Array): PreparedImage => {
		const ids = idsOf(fileId, bytes);
		const keep = Effect.gen(function* () {
			const kept = yield* blobs.list(imagesFolder(fileId));
			if (kept.some((entry) => entry.key === imageKey(ids))) return;
			const keptBytes = kept.reduce((total, entry) => total + entry.size, 0);
			if (keptBytes + bytes.byteLength > MAX_FILE_IMAGES_BYTES) {
				return yield* new FileImagesFull({ maxSize: MAX_FILE_IMAGES_BYTES });
			}
			yield* blobs
				.put(imageKey(ids), { stream: Stream.succeed(bytes), contentType: type })
				.pipe(Effect.catchTag("BlobTooLarge", ({ maxSize }) => new FileTooLarge({ maxSize })));
		}).pipe(Effect.catchTags(storeOutagesAsDefects));
		return { ids, keep, size: bytes.byteLength };
	};

	return Service.of({
		keep: (canEdit, image) =>
			operation(
				"keep",
				Effect.gen(function* () {
					const fileId = yield* liveFileId(canEdit.reach.file.value);
					const bytes = yield* readImageBytes(image.stream);
					if (imageTypeOf(bytes) !== image.type)
						return yield* new FileImageNotOfType({ type: image.type });
					const imageToKeep = prepare(fileId, image.type, bytes);
					yield* imageToKeep.keep;
					return imageToKeep.ids;
				}),
			),

		prepareAttachment: (canChange, attachmentId) =>
			operation(
				"prepareAttachment",
				Effect.gen(function* () {
					const principal = canChange.reach.principal.value;
					if (principal._tag !== "BotForAsker" && principal._tag !== "AutomationRun")
						return yield* new ResourceHidden({ resource: "file" });
					const fileId = yield* liveFileId(canChange.reach.file.value);
					const attachment = yield* chatFiles.readMessageFile({
						chatId: principal.chat,
						fileId: attachmentId,
					});
					const bytes = yield* readImageBytes(attachment.stream);
					const type = imageTypeOf(bytes);
					if (!type) return yield* new FileImageNotOfType({ type: attachment.contentType });
					return prepare(fileId, type, bytes);
				}).pipe(Effect.catchTags(storeOutagesAsDefects)),
			),

		read: (reach, imageId) =>
			operation(
				"read",
				Effect.gen(function* () {
					const ids = fileImageIds({ fileId: yield* liveFileId(reach.file.value), imageId });
					if (!ids) return yield* new FileImageNotFound({ imageId });
					const stored = yield* blobs
						.get(imageKey(ids))
						.pipe(Effect.catchTag("BlobNotFound", () => new FileImageNotFound({ imageId })));
					return {
						contentType: stored.contentType,
						size: stored.size,
						stream: stored.stream.pipe(
							Stream.catchTag("BlobNotFound", () =>
								Stream.fail(new FileImageNotFound({ imageId })),
							),
						),
					};
				}).pipe(Effect.catchTags(storeOutagesAsDefects)),
			),
	});
});

export const layerNoDeps = processLayer(Layer.effect(Service, make));

export const layer = layerNoDeps.pipe(Layer.provide(ChatFileStore.layer));

/** Validated image bytes and their permanent address. Keeping them is idempotent. */
export interface PreparedImage {
	readonly ids: FileImageIds;
	readonly size: number;
	readonly keep: Effect.Effect<void, FileTooLarge | FileImagesFull>;
}

/** An image a file keeps, being read: its media type, its size in bytes, and its bytes. */
export interface KeptImage {
	readonly contentType: string;
	readonly size: number;
	readonly stream: Stream.Stream<Uint8Array, FileImageNotFound | BlobStore.Failure>;
}

const LIVE_KINDS: ReadonlySet<string> = new Set(LIVE_FILE_KINDS);

/**
 * A blob store that cannot be reached, or refuses, is the server's fault, not
 * the member's: logged in full, and answered as a defect.
 */
const storeOutagesAsDefects = {
	BlobStoreUnavailable: Effect.die,
	BlobStoreRejected: Effect.die,
} as const;

const readImageBytes = <E extends UploadInterrupted | ChatFileNotFound | BlobStore.Failure>(
	stream: Stream.Stream<Uint8Array, E>,
) =>
	Stream.runCollect(BlobStore.atMost(stream, MAX_FILE_IMAGE_BYTES)).pipe(
		Effect.map((chunks) => Buffer.concat(chunks)),
		Effect.catchTag("BlobTooLarge", () => new FileTooLarge({ maxSize: MAX_FILE_IMAGE_BYTES })),
	);

/** The ids `bytes`, an image for the file `fileId`, are addressed by: the file's, and the SHA-256 of the bytes. */
function idsOf(fileId: string, bytes: Uint8Array): FileImageIds {
	const imageId = createHash("sha256").update(bytes).digest("hex");
	const ids = fileImageIds({ fileId, imageId });
	if (!ids) throw new Error(`File ${fileId} has an id no image's address holds`);
	return ids;
}

/** Under the file's folder, so its images are deleted with it, as its versions are. */
function imageKey({ fileId, imageId }: FileImageIds): BlobStore.Key {
	return BlobStore.key("files", fileId, "images", imageId);
}

/** Where every image a file keeps is, to count them by. */
function imagesFolder(fileId: string): BlobStore.Key {
	return BlobStore.key("files", fileId, "images");
}
