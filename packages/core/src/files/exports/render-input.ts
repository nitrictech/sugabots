import {
	type FileImageType,
	imageTypeOf,
	type LiveFileKind,
	SVG_TYPE,
	type WrittenFile,
} from "@sugabots/contracts";
import type { FileImageIds } from "@sugabots/contracts/http";
import type { Node } from "@tiptap/pm/model";
import { Effect, type Schema } from "effect";
import { type RasterHeader, rasterHeaderOf } from "./image-headers.ts";
import { ownImagesIn } from "./slide-design.ts";

export const EXPORT_FORMATS = {
	docx: {
		kinds: ["markdown"],
		contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
	},
	pptx: {
		kinds: ["slides"],
		contentType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
	},
	pdf: { kinds: ["markdown", "slides"], contentType: "application/pdf" },
} satisfies Record<string, { kinds: LiveFileKind[]; contentType: string }>;

/** PDFKit embeds these directly. Other formats need conversion before it can draw them. */
export const NATIVE_PDF_IMAGE_TYPES: ReadonlySet<FileImageType> = new Set([
	"image/png",
	"image/jpeg",
]);

/** The kinds of image a deck's PDF draws: those PDFKit embeds, and SVG, as a PNG of its drawing (`svg-images.ts`). */
export const SLIDE_PDF_IMAGE_TYPES: ReadonlySet<FileImageType> = new Set([
	...NATIVE_PDF_IMAGE_TYPES,
	SVG_TYPE,
]);

/**
 * What the export renderer is given of an image: a raster image's header, or
 * an SVG whole, without its bytes when it has more than a deck may draw
 * (`MOST_DRAWN_SVG_BYTES`).
 */
export type ExportImage =
	| RasterHeader
	| { readonly contentType: typeof SVG_TYPE; readonly bytes: Uint8Array | undefined };

/**
 * The most bytes an SVG may have for a deck to draw it: resvg, whose
 * WebAssembly keeps the most memory it has ever held for the renderer's life,
 * kept about 30 MB to read and draw one this large, as measured, of the 128 MB
 * a hosted renderer's isolate has (`svg-images.ts`).
 */
export const MOST_DRAWN_SVG_BYTES = 1024 * 1024;

/** All SVG sources sent across RPC, plus the PNGs the renderer keeps until
 * the file is written. Keep the input below the 32 MiB RPC limit even when
 * the deck contains the full 50 MiB of stored images.
 */
export const MOST_SVG_BYTES_PER_FILE = 16 * 1024 * 1024;

/** The images a file keeps that its content shows, by address. */
export type KeptImages = ReadonlyMap<
	string,
	{ readonly imageId: string; readonly image: ExportImage }
>;

/** The images `content` shows that the file `fileId` keeps, leaving out any `imageOf` gives nothing for. */
export const keptImagesIn = <E, R>(
	content: Node,
	fileId: string,
	imageOf: (image: FileImageIds) => Effect.Effect<ExportImage | undefined, E, R>,
): Effect.Effect<KeptImages, E, R> =>
	Effect.map(
		Effect.forEach(ownImagesIn(content, { fileId }), ([address, ids]) =>
			Effect.map(imageOf(ids), (image) => [address, ids.imageId, image] as const),
		),
		(found) =>
			new Map(
				found.flatMap(([address, imageId, image]) =>
					image ? [[address, { imageId, image }] as const] : [],
				),
			),
	);

/** What an export is given of the image `bytes`: `undefined` when they are of no kind a file keeps, or say no size. */
export function exportImageIn(bytes: Uint8Array<ArrayBuffer>): ExportImage | undefined {
	if (imageTypeOf(bytes) === SVG_TYPE) return { contentType: SVG_TYPE, bytes };
	return rasterHeaderOf(bytes);
}

/** `bytes`, copied if they are a view into a larger buffer, so they fill their own buffer. */
export const owned = (bytes: Uint8Array): Uint8Array<ArrayBuffer> =>
	bytes.buffer instanceof ArrayBuffer &&
	bytes.byteOffset === 0 &&
	bytes.byteLength === bytes.buffer.byteLength
		? new Uint8Array(bytes.buffer)
		: Uint8Array.from(bytes);

/**
 * The snapshot of a file to export and its images, by id, handed to the
 * export renderer after the reader's access check. The document is its JSON
 * as ProseMirror writes it, carried as structured clone carries it,
 * unchecked, as JSON would refuse an attribute left `undefined` or `NaN`.
 */
export interface ExportInput {
	readonly format: keyof typeof EXPORT_FORMATS;
	readonly kind: LiveFileKind;
	readonly file: Pick<WrittenFile, "id" | "title">;
	readonly document: Schema.JsonObject;
	readonly images: ReadonlyMap<string, ExportImage>;
}
