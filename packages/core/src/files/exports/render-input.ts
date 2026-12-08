import {
	type FileImageType,
	imageTypeOf,
	LIVE_FILE_KINDS,
	type LiveFileKind,
	SVG_TYPE,
	writtenFileSchema,
} from "@sugabots/contracts";
import { SlidePictureExportFailed, WordExportFailed } from "@sugabots/contracts/errors/files";
import type { FileImageIds } from "@sugabots/contracts/http";
import type { Node } from "@tiptap/pm/model";
import { Effect, Predicate, Schema, SchemaGetter } from "effect";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Transferable from "effect/workers/Transferable";
import { rasterHeaderOf, rasterHeaderSchema } from "./image-headers.ts";
import { officePackageSchema } from "./package-images.ts";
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

const exportSvgSchema = Schema.Struct({
	contentType: Schema.Literal(SVG_TYPE),
	bytes: Transferable.Uint8Array,
});
export type ExportSvg = typeof exportSvgSchema.Type;

/**
 * What the render worker is given of an image: a raster image by its header
 * alone, its bytes read only when the export reaches it, or an SVG whole,
 * since its drawing needs all of it. An SVG's bytes move to the worker, so
 * they must fill their own buffer.
 */
const exportImageSchema = Schema.Union([rasterHeaderSchema, exportSvgSchema]);
export type ExportImage = typeof exportImageSchema.Type;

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

/** `bytes`, copied if they are a view into a larger buffer, so they can move to or from the render worker. */
export const owned = (bytes: Uint8Array): Uint8Array<ArrayBuffer> =>
	bytes.buffer instanceof ArrayBuffer &&
	bytes.byteOffset === 0 &&
	bytes.byteLength === bytes.buffer.byteLength
		? new Uint8Array(bytes.buffer)
		: Uint8Array.from(bytes);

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
	images: Schema.ReadonlyMap(Schema.String, exportImageSchema),
};

const officeInputSchema = Schema.Struct({
	format: Schema.Literals(["docx", "pptx"]),
	...snapshotFields,
});
const pdfInputSchema = Schema.Struct({ format: Schema.Literal("pdf"), ...snapshotFields });

/** The snapshot and its images, by id, sent to the render worker after the reader's access check. */
export type ExportInput = typeof officeInputSchema.Type | typeof pdfInputSchema.Type;

/**
 * What the export worker (`render-worker.ts`) does. It draws a Word or
 * PowerPoint file with a placeholder for each image (`OfficePackage`), and a
 * PDF as a stream of its bytes, each sent once the last is taken. A PDF asks
 * on its `images` port for each raster image's bytes, one at a time, by id,
 * and is answered with them. Bytes move rather than being copied. A
 * `SlidePictureExportFailed` numbers the slides of the deck as it was drawn.
 */
export const ExportRenders = RpcGroup.make(
	Rpc.make("RenderOffice", {
		payload: officeInputSchema,
		success: officePackageSchema,
		error: Schema.Union([SlidePictureExportFailed, WordExportFailed]),
	}),
	Rpc.make("RenderPdf", {
		payload: { input: pdfInputSchema, images: Transferable.MessagePort },
		success: Transferable.Uint8Array,
		error: SlidePictureExportFailed,
		stream: true,
	}),
);
