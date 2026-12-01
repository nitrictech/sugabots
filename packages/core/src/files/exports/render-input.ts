import type { FileImageType, LiveFileKind, WrittenFile } from "@sugabots/contracts";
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
