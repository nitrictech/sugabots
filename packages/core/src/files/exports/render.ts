import type {
	FileImageNotFound,
	SlidePictureExportFailed,
	WordExportFailed,
} from "@sugabots/contracts/errors/files";
import type { FileImageIds } from "@sugabots/contracts/http";
import { liveDocumentSchema } from "@sugabots/contracts/live-document-text";
import { Effect, Queue, Stream } from "effect";
import { Ids } from "../../ids/ids.ts";
import type { Drawing } from "./drawing.ts";
import { type OfficePackage, withImagesStreamedIn } from "./package-images.ts";
import type { ExportInput } from "./render-input.ts";

/** Why a file can't be rendered, which its download says: a deck's SVG that can't be drawn, or a document Word can't hold. */
export type RenderFailure = SlidePictureExportFailed | WordExportFailed;

/** The bytes of the raster image `imageId`, which the file keeps. */
export type ImageBytes = (imageId: string) => Effect.Effect<Uint8Array, FileImageNotFound>;

/**
 * The file `input` is rendered as, sent as it is made, drawn with `drawing`.
 * Each raster image's bytes are asked of `imageBytes` as the file reaches
 * it, one at a time. A `SlidePictureExportFailed` numbers the deck's slides
 * as drawn.
 */
export const renderedFile = (
	drawing: Drawing,
	input: ExportInput,
	imageBytes: ImageBytes,
): Stream.Stream<Uint8Array, RenderFailure | FileImageNotFound> => {
	const document = liveDocumentSchema(input.kind).nodeFromJSON(input.document);
	const imageOf = ({ imageId }: FileImageIds) => Effect.succeed(input.images.get(imageId));
	if (input.format === "pdf") {
		return Stream.callback<Uint8Array, RenderFailure | FileImageNotFound>(
			(sent) =>
				Effect.flatMap(
					Effect.promise(() => import("./pdf.ts")),
					({ pdfFileOf }) =>
						pdfFileOf(drawing, input.file, document, imageOf, imageBytes, (bytes) =>
							Effect.asVoid(Queue.offer(sent, bytes)),
						),
				).pipe(Effect.andThen(Queue.end(sent))),
			{ bufferSize: 1 },
		);
	}
	const office: Effect.Effect<OfficePackage, RenderFailure> =
		input.format === "docx"
			? Effect.flatMap(
					Effect.promise(() => import("./word.ts")),
					({ wordFileOf }) =>
						wordFileOf(input.file, document, imageOf).pipe(Effect.provide(Ids.layer)),
				)
			: Effect.flatMap(
					Effect.promise(() => import("./powerpoint.ts")),
					({ powerPointFileOf }) => powerPointFileOf(drawing, input.file, document, imageOf),
				);
	return Stream.unwrap(
		Effect.map(office, (packaged) =>
			withImagesStreamedIn(packaged, (imageId) => Stream.fromEffect(imageBytes(imageId))),
		),
	);
};
