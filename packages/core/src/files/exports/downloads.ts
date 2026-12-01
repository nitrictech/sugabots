export * as FileDownloads from "./downloads.ts";

import { type FileImageType, fileImageTypeSchema, imageTypeOf } from "@sugabots/contracts";
import type { LiveDocumentUnreadable, WordExportFailed } from "@sugabots/contracts/errors/files";
import { ResourceHidden } from "@sugabots/contracts/errors/proofs";
import type { FileImageIds } from "@sugabots/contracts/http";
import { Context, Effect, Layer, Schema, Stream } from "effect";
import { serviceOperations } from "../../database/database.ts";
import { Ids } from "../../ids/ids.ts";
import type { ReachesFile } from "../../proofs/reaches-file.ts";
import { processLayer, Tier } from "../../tiers.ts";
import { Files } from "../files.ts";
import { FileImages } from "../images.ts";
import { LiveDocuments } from "../live-documents/live-documents.ts";
import { WORD_CONTENT_TYPE, wordFileOf } from "./word.ts";

export interface Interface {
	/** Downloads the markdown file as members see it, including its kept images. Other file kinds are hidden. */
	readonly word: <P, F>(
		reach: ReachesFile<P, F>,
	) => Effect.Effect<Download, ResourceHidden | LiveDocumentUnreadable | WordExportFailed>;
}

export class Service extends Context.Service<Service, Interface>()("@sugabots/core/FileDownloads") {
	declare readonly [Tier]: "process";
}

export const make = Effect.gen(function* () {
	const operation = yield* serviceOperations<Interface>("FileDownloads");
	const files = yield* Files.Service;
	const live = yield* LiveDocuments.Service;
	const images = yield* FileImages.Service;
	const ids = yield* Ids.Service;
	const keptImage =
		<P, F>(reach: ReachesFile<P, F>) =>
		(image: FileImageIds): Effect.Effect<Image | undefined, ResourceHidden> =>
			images.read(reach, image.imageId).pipe(
				Effect.flatMap(({ contentType, stream }) =>
					isImageType(contentType)
						? Effect.map(Stream.runCollect(stream), (chunks) => {
								const bytes = Buffer.concat(chunks);
								const type = imageTypeOf(bytes);
								return type && { contentType: type, bytes };
							})
						: Effect.succeed(undefined),
				),
				Effect.catchTags({
					FileImageNotFound: () => Effect.succeed(undefined),
					BlobStoreUnavailable: Effect.die,
					BlobStoreRejected: Effect.die,
				}),
			);

	return Service.of({
		word: (reach) =>
			operation(
				"word",
				Effect.gen(function* () {
					const shown = yield* files.summary(reach);
					if (shown.kind !== "markdown") return yield* new ResourceHidden({ resource: "file" });
					const document = yield* live
						.documentAsShown(reach)
						.pipe(Effect.catchTag("DeckHtmlUnreadable", Effect.die));
					const bytes = yield* wordFileOf(shown, document, keptImage(reach)).pipe(
						Effect.provideService(Ids.Service, ids),
					);
					return { name: `${shown.title}.docx`, contentType: WORD_CONTENT_TYPE, bytes };
				}),
			),
	});
});

export const layerNoDeps = processLayer(Layer.effect(Service, make));

/**
 * With the files it reads and the images they keep, and the live documents
 * they are drawn from, the one copy the process holds (see
 * `operations/layer.ts`).
 */
export const layer = layerNoDeps.pipe(
	Layer.provide(Layer.mergeAll(Files.layer, FileImages.layer, LiveDocuments.layer)),
);

/** A file made to save: the file's title with its format's extension, its media type and its bytes. */
export interface Download {
	readonly name: string;
	readonly contentType: string;
	readonly bytes: Uint8Array;
}

const isImageType = Schema.is(fileImageTypeSchema);

/** An image a file keeps, for a download to hold: its bytes, and their media type. */
export interface Image {
	readonly contentType: FileImageType;
	readonly bytes: Uint8Array;
}
