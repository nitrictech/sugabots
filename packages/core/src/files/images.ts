export * as FileImages from "./images.ts";

import { createHash } from "node:crypto";
import {
	type FileImageType,
	fileImageTypeSchema,
	imageTypeOf,
	importKind,
	isEditedLive,
	type LiveFileKind,
	MAX_FILE_IMAGE_BYTES,
	MAX_FILE_IMAGES_BYTES,
	type RasterImageType,
	SVG_TYPE,
} from "@sugabots/contracts";
import type { ChatFileNotFound } from "@sugabots/contracts/errors/chat-reads";
import { FileTooLarge, type UploadInterrupted } from "@sugabots/contracts/errors/chats";
import {
	FileImageNotFound,
	FileImageNotOfType,
	FileImagesFull,
} from "@sugabots/contracts/errors/files";
import {
	type ActionForbidden,
	type BotCannotReach,
	ResourceHidden,
} from "@sugabots/contracts/errors/proofs";
import {
	type FileImageIds,
	fileImageAddress,
	fileImageAt,
	fileImageIds,
} from "@sugabots/contracts/http";
import type { editImageAttachmentSchema } from "@sugabots/contracts/operations/files";
import { and, eq } from "drizzle-orm";
import { Context, Effect, Layer, Schema, Stream } from "effect";
import { BlobStore } from "../blob-store/blob-store.ts";
import { query, serviceOperations } from "../database/database.ts";
import { file, fileVersion } from "../database/schema.ts";
import type { CanChangeFile } from "../proofs/can-change-file.ts";
import { type CanEditFile, commitFileChange } from "../proofs/can-edit-file.ts";
import type { ReachesFile } from "../proofs/reaches-file.ts";
import { processLayer, Tier } from "../tiers.ts";
import { ChatFileStore } from "./chat-file-store.ts";
import { rewriteAsStaticSvg, type StaticSvg } from "./static-svg.ts";

/**
 * The images a file members edit live keeps, to show in it. Each is kept in
 * the blob store under the file's folder, `files/<fileId>/images/<imageId>`,
 * which the `file_blob_deletion` trigger queues for deletion with the file.
 * An image's id is the SHA-256 of its bytes, in hex, so the same image kept
 * twice is kept once. Whoever may edit the file keeps one, and whoever
 * reaches it reads them. The blob store failing to keep or open an image is
 * the server's fault, not the member's: a defect.
 *
 * Only a deck keeps SVGs, each written again as static artwork (see
 * `rewriteAsStaticSvg`), and its id is the digest of what is kept.
 */
export interface Interface {
	/**
	 * Keeps `image.stream` as an image of `image.type` for the file `canEdit`
	 * is about, and answers the ids it is addressed by. Keeping nothing, fails
	 * with `ResourceHidden` for a file of a kind members don't edit live, with
	 * `FileTooLarge` past `MAX_FILE_IMAGE_BYTES` or what the blob store keeps,
	 * with `FileImageNotOfType` when its bytes aren't an image of
	 * `image.type` the file keeps, with `FileImagesFull` when the file's
	 * images would come to more than `MAX_FILE_IMAGES_BYTES`, and with `UploadInterrupted` when its
	 * bytes stop short. Images kept at the same moment may each pass that
	 * check, so it bounds them only roughly.
	 */
	readonly keep: <P, F>(
		canEdit: CanEditFile<P, F>,
		image: { type: FileImageType; stream: Stream.Stream<Uint8Array, UploadInterrupted> },
	) => Effect.Effect<
		FileImageIds,
		| ResourceHidden
		| ActionForbidden
		| BotCannotReach
		| FileTooLarge
		| FileImageNotOfType
		| FileImagesFull
		| UploadInterrupted
	>;
	/**
	 * Resolves posted images to their file addresses. The edit keeps them after it validates their placement.
	 * Fails with `FileImageNotOfType` for a posted file that isn't an image the file keeps.
	 */
	readonly prepareAttachments: <P, F>(
		canChange: CanChangeFile<P, F>,
		parts: readonly (string | typeof editImageAttachmentSchema.Type)[],
	) => Effect.Effect<
		PreparedAttachments,
		ResourceHidden | ChatFileNotFound | FileTooLarge | FileImageNotOfType | FileImagesFull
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

	/** The file `fileId` names, when it is of a kind members edit live; hidden otherwise. */
	const liveFile = (fileId: string) =>
		Effect.gen(function* () {
			const [row] = yield* query((db) =>
				db
					.select({ kind: file.kind, originalName: fileVersion.originalName })
					.from(file)
					.innerJoin(fileVersion, and(eq(fileVersion.fileId, file.id), eq(fileVersion.number, 1)))
					.where(eq(file.id, fileId)),
			);
			if (row?.kind === "upload" && row.originalName) {
				const kind = importKind(row.originalName);
				if (kind) return { id: fileId, kind };
			}
			if (!row || !isEditedLive(row)) return yield* new ResourceHidden({ resource: "file" });
			return { id: fileId, kind: row.kind };
		});

	const keepImages = (fileId: string, images: readonly ImageBytes[]) =>
		Effect.gen(function* () {
			const kept = yield* blobs.list(imagesFolder(fileId));
			const missing = new Map(images.map((image) => [imageKey(image.ids), image]));
			for (const entry of kept) missing.delete(entry.key);
			if (!missing.size) return;
			const keptBytes = kept.reduce((total, entry) => total + entry.size, 0);
			const newBytes = [...missing.values()].reduce(
				(total, image) => total + image.bytes.byteLength,
				0,
			);
			if (keptBytes + newBytes > MAX_FILE_IMAGES_BYTES) {
				return yield* new FileImagesFull({ maxSize: MAX_FILE_IMAGES_BYTES });
			}
			for (const [key, image] of missing) {
				yield* blobs
					.put(key, { stream: Stream.succeed(image.bytes), contentType: image.type })
					.pipe(Effect.catchTag("BlobTooLarge", ({ maxSize }) => new FileTooLarge({ maxSize })));
			}
		}).pipe(Effect.catchTags(storeOutagesAsDefects));

	const readAttachment = (chatId: string, attachmentId: string, kind: LiveFileKind) =>
		Effect.gen(function* () {
			const attachment = yield* chatFiles.readMessageFile({ chatId, fileId: attachmentId });
			const bytes = yield* readImageBytes(attachment.stream);
			const type = imageTypeOf(bytes);
			if (!type)
				return yield* new FileImageNotOfType({
					type: attachment.contentType,
					reason: Schema.is(fileImageTypeSchema)(attachment.contentType)
						? "typeMismatch"
						: "typeNotKept",
				});
			return yield* imageKeptBy(kind, type, bytes);
		});

	return Service.of({
		keep: (canEdit, image) =>
			operation(
				"keep",
				Effect.gen(function* () {
					const keeping = yield* liveFile(canEdit.reach.file.value);
					const bytes = yield* readImageBytes(image.stream);
					if (imageTypeOf(bytes) !== image.type)
						return yield* new FileImageNotOfType({ type: image.type, reason: "typeMismatch" });
					const kept = yield* imageKeptBy(keeping.kind, image.type, bytes);
					const ids = idsOf(keeping.id, kept.bytes);
					yield* commitFileChange(canEdit, keepImages(keeping.id, [{ ids, ...kept }]));
					return ids;
				}),
			),

		prepareAttachments: (canChange, parts) =>
			operation(
				"prepareAttachments",
				Effect.gen(function* () {
					if (parts.every((part) => typeof part === "string")) return { parts, keep: Effect.void };
					const principal = canChange.reach.principal.value;
					// Moving a private attachment into a project requires sharing it separately.
					if (
						(principal._tag !== "BotForAsker" && principal._tag !== "AutomationRun") ||
						principal.bounds.project !== canChange.reach.project.id
					)
						return yield* new ResourceHidden({ resource: "file" });
					const changing = yield* liveFile(canChange.reach.file.value);
					const byAttachment = new Map<string, ImageBytes>();
					const resolved: ResolvedPart[] = [];
					let preparedBytes = 0;
					for (const part of parts) {
						if (typeof part === "string") {
							resolved.push(part);
							continue;
						}
						let image = byAttachment.get(part.imageAttachment);
						if (!image) {
							const attachment = yield* readAttachment(
								principal.chat,
								part.imageAttachment,
								changing.kind,
							);
							image = { ...attachment, ids: idsOf(changing.id, attachment.bytes) };
							preparedBytes += image.bytes.byteLength;
							if (preparedBytes > MAX_FILE_IMAGES_BYTES)
								return yield* new FileImagesFull({ maxSize: MAX_FILE_IMAGES_BYTES });
							byAttachment.set(part.imageAttachment, image);
						}
						resolved.push({ address: fileImageAddress(image.ids), alt: part.alt });
					}
					return { parts: resolved, keep: keepImages(changing.id, [...byAttachment.values()]) };
				}).pipe(Effect.catchTags(storeOutagesAsDefects)),
			),

		read: (reach, imageId) =>
			operation(
				"read",
				Effect.gen(function* () {
					const ids = fileImageIds({ fileId: (yield* liveFile(reach.file.value)).id, imageId });
					if (!ids) return yield* new FileImageNotFound({ imageId });
					const stored = blobs
						.get(imageKey(ids))
						.pipe(Effect.catchTag("BlobNotFound", () => new FileImageNotFound({ imageId })));
					const first = yield* stored;
					// A store's stream reads its blob once, so each later run gets what is stored then.
					let unread: typeof first.stream | undefined = first.stream;
					const stream = Stream.suspend(() => {
						const opened = unread ?? Stream.unwrap(Effect.map(stored, ({ stream }) => stream));
						unread = undefined;
						return opened;
					});
					return {
						contentType: first.contentType,
						size: first.size,
						stream: stream.pipe(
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

/** Copies the images whose addresses `content` holds to the file `copyId`, and returns it naming the copies. */
export const copyImages = (
	blobs: BlobStore.Interface,
	content: string,
	fileId: string,
	copyId: string,
) =>
	Effect.gen(function* () {
		let copied = content;
		const addresses = new RegExp(`/api/files/${fileId}/images/[0-9a-f]{64}`, "g");
		for (const address of new Set(content.match(addresses))) {
			const source = fileImageAt(address);
			if (!source) continue;
			const copy: FileImageIds = { ...source, fileId: copyId };
			yield* Effect.flatMap(blobs.get(imageKey(source)), ({ stream, contentType }) =>
				blobs.put(imageKey(copy), { stream, contentType }),
			).pipe(Effect.catchTag("BlobNotFound", () => Effect.void));
			copied = copied.replaceAll(address, fileImageAddress(copy));
		}
		return copied;
	}).pipe(Effect.orDie);

type ImageToKeep =
	| { readonly type: RasterImageType; readonly bytes: Uint8Array }
	| { readonly type: typeof SVG_TYPE; readonly bytes: StaticSvg };

type ImageBytes = ImageToKeep & { readonly ids: FileImageIds };

type ResolvedPart = string | { readonly address: string; readonly alt: string };

interface PreparedAttachments {
	readonly parts: readonly ResolvedPart[];
	readonly keep: Effect.Effect<void, FileTooLarge | FileImagesFull>;
}

/** An image a file keeps, being read: its media type, its size in bytes, and its bytes. */
export interface KeptImage {
	readonly contentType: string;
	readonly size: number;
	readonly stream: Stream.Stream<Uint8Array, FileImageNotFound | BlobStore.Failure>;
}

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

/**
 * imageKeptBy prepares the bytes of a recognized image for storage. Raster
 * images keep their bytes. Only a deck keeps SVG, rewritten as static artwork.
 */
function imageKeptBy(
	kind: LiveFileKind,
	type: FileImageType,
	bytes: Uint8Array,
): Effect.Effect<ImageToKeep, FileImageNotOfType> {
	if (type !== SVG_TYPE) return Effect.succeed({ type, bytes });
	if (kind !== "slides")
		return Effect.fail(new FileImageNotOfType({ type, reason: "typeNotKept" }));
	const svg = rewriteAsStaticSvg(bytes);
	if (!svg) return Effect.fail(new FileImageNotOfType({ type, reason: "staticSvgRefused" }));
	return Effect.succeed({ type, bytes: svg });
}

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
