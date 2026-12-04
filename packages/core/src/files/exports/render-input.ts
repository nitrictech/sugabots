import type { FileImageType, LiveFileKind, WrittenFile } from "@sugabots/contracts";
import type { SlidePictureExportFailed } from "@sugabots/contracts/errors/files";
import type { Schema } from "effect";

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
	"image/svg+xml",
]);

/** The snapshot and owned image buffers sent to a worker after the reader's access check. */
export interface ExportInput {
	readonly format: keyof typeof EXPORT_FORMATS;
	readonly kind: LiveFileKind;
	readonly file: Pick<WrittenFile, "id" | "title">;
	readonly document: Schema.JsonObject;
	readonly images: ReadonlyMap<string, ExportImage>;
}

export interface ExportImage {
	readonly contentType: FileImageType;
	readonly bytes: Uint8Array<ArrayBuffer>;
}

/** Plain fields retain the picture's location when the worker sends the failure to the HTTP process. */
export type ExportPictureLocation = Pick<SlidePictureExportFailed, "slideNumber" | "description">;
