import {
	type FileImageType,
	fileImageTypeSchema,
	imageTypeOf,
	LIVE_FILE_KINDS,
	type LiveFileKind,
	SVG_TYPE,
	writtenFileSchema,
} from "@sugabots/contracts";
import { SlidePictureExportFailed, WordExportFailed } from "@sugabots/contracts/errors/files";
import { Predicate, Schema, SchemaGetter } from "effect";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Transferable from "effect/workers/Transferable";
import { rasterHeaderOf, rasterHeaderSchema } from "./image-headers.ts";
import { officePackageSchema } from "./package-images.ts";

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

/** An image sent to a worker. Its bytes move there, so they must fill their own buffer. */
const exportImageSchema = Schema.Struct({
	contentType: fileImageTypeSchema,
	bytes: Transferable.Uint8Array,
});
export type ExportImage = typeof exportImageSchema.Type;

/**
 * What a Word or PowerPoint file is given of an image: a raster image by its
 * header alone, as the file holds a placeholder of its size until it is sent
 * (`placeholderOf`), or an SVG whole, since its drawing needs all of it.
 */
const officeImageSchema = Schema.Union([
	rasterHeaderSchema,
	Schema.Struct({ contentType: Schema.Literal(SVG_TYPE), bytes: Transferable.Uint8Array }),
]);
export type OfficeImage = typeof officeImageSchema.Type;

/** What a Word or PowerPoint file is given of the image `bytes`: `undefined` when they are of no kind a file keeps, or say no size. */
export function officeImageIn(bytes: Uint8Array<ArrayBuffer>): OfficeImage | undefined {
	if (imageTypeOf(bytes) === SVG_TYPE) return { contentType: SVG_TYPE, bytes };
	return rasterHeaderOf(bytes);
}

/**
 * A document's JSON as ProseMirror writes it, sent to a worker as structured
 * clone carries it: unchecked, as JSON would refuse an attribute left
 * `undefined` or `NaN`.
 */
const documentJsonSchema = Schema.declare((u): u is Schema.JsonObject => Predicate.isObject(u), {
	expected: "a document's JSON",
	toCodecJson: () =>
		Schema.link()(Schema.Any, {
			decode: SchemaGetter.passthrough(),
			encode: SchemaGetter.passthrough(),
		}),
});

const snapshotFields = {
	kind: Schema.Literals(LIVE_FILE_KINDS),
	file: Schema.Struct({ id: writtenFileSchema.fields.id, title: writtenFileSchema.fields.title }),
	document: documentJsonSchema,
};

/**
 * The snapshot and owned image buffers sent to a worker after the reader's
 * access check: a PDF's images whole, and a Word or PowerPoint file's as
 * `OfficeImage`s.
 */
const exportInputSchema = Schema.Union([
	Schema.Struct({
		format: Schema.Literal("pdf"),
		...snapshotFields,
		images: Schema.ReadonlyMap(Schema.String, exportImageSchema),
	}),
	Schema.Struct({
		format: Schema.Literals(["docx", "pptx"]),
		...snapshotFields,
		images: Schema.ReadonlyMap(Schema.String, officeImageSchema),
	}),
]);
export type ExportInput = typeof exportInputSchema.Type;

/**
 * What the export worker (`render-worker.ts`) does: draw an `ExportInput` as
 * its format's file, whose bytes move back rather than being copied: a PDF
 * whole, and a Word or PowerPoint file with a placeholder for each image
 * (`OfficePackage`). A `SlidePictureExportFailed` numbers the slides of the
 * deck as it was drawn.
 */
export const ExportRenders = RpcGroup.make(
	Rpc.make("RenderExport", {
		payload: exportInputSchema,
		success: Schema.Union([Transferable.Uint8Array, officePackageSchema]),
		error: Schema.Union([SlidePictureExportFailed, WordExportFailed]),
	}),
);
