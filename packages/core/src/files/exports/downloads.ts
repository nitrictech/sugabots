export * as FileDownloads from "./downloads.ts";

import {
	type FileImageType,
	fileImageTypeSchema,
	imageTypeOf,
	type WrittenFile,
} from "@sugabots/contracts";
import {
	type DeckHtmlUnreadable,
	EverySlideSkipped,
	FileExportBusy,
	type LiveDocumentUnreadable,
	type PowerPointTablesTooLarge,
	SlidePictureExportFailed,
	WordExportFailed,
} from "@sugabots/contracts/errors/files";
import { ResourceHidden } from "@sugabots/contracts/errors/proofs";
import type { FileImageIds } from "@sugabots/contracts/http";
import { liveDocumentKind } from "@sugabots/contracts/live-document-text";
import { isSkipped, presentedDeckOf } from "@sugabots/contracts/live-slides";
import type { Node } from "@tiptap/pm/model";
import { Context, Effect, Layer, Option, Schema, Semaphore, Stream } from "effect";
import { move, Piscina, transferableSymbol, valueSymbol } from "piscina";
import { serviceOperations } from "../../database/database.ts";
import type { ReachesFile } from "../../proofs/reaches-file.ts";
import { processLayer, Tier } from "../../tiers.ts";
import { Files } from "../files.ts";
import { FileImages } from "../images.ts";
import { LiveDocuments } from "../live-documents/live-documents.ts";
import { requireTablesFitPowerPoint } from "./powerpoint-tables.ts";
import {
	EXPORT_FORMATS,
	type ExportImage,
	type ExportInput,
	type ExportPictureFailure,
	SLIDE_PDF_IMAGE_TYPES,
} from "./render-input.ts";
import { ownImagesIn } from "./slide-design.ts";

/**
 * The files a file members edit live downloads as, for a member to save: a
 * document as a Word file, a deck as a PowerPoint file, and either as a PDF.
 * Each is made from the file as members see it now (see
 * `LiveDocuments.documentAsShown`), with the images it keeps, and named after
 * its title. Whoever reaches the file may download it.
 */
export interface Interface {
	/** The markdown file `reach` is about as a Word file; any other kind is hidden. */
	readonly word: <P, F>(
		reach: ReachesFile<P, F>,
	) => Effect.Effect<
		Download,
		ResourceHidden | LiveDocumentUnreadable | WordExportFailed | FileExportBusy
	>;
	/**
	 * The deck `reach` is about as a PowerPoint file; any other kind is hidden.
	 * Fails with `LiveDocumentUnreadable` for a live deck holding what no deck
	 * can, with `DeckHtmlUnreadable` for a deck nobody has opened whose last
	 * version can't be read whole, and with `PowerPointTablesTooLarge` for a
	 * deck whose tables would be too large for the file, before any of it is
	 * written.
	 */
	readonly powerPoint: <P, F>(
		reach: ReachesFile<P, F>,
	) => Effect.Effect<Download, DownloadRefusal | PowerPointTablesTooLarge>;
	/**
	 * The document or deck `reach` is about as a PDF. A deck gets one page per
	 * slide it presents, leaving out the slides skipped when presenting, and
	 * fails with `EverySlideSkipped` when that leaves none.
	 */
	readonly pdf: <P, F>(
		reach: ReachesFile<P, F>,
	) => Effect.Effect<Download, DownloadRefusal | EverySlideSkipped>;
}

export class Service extends Context.Service<Service, Interface>()("@sugabots/core/FileDownloads") {
	declare readonly [Tier]: "process";
}

export const make = Effect.gen(function* () {
	const operation = yield* serviceOperations<Interface>("FileDownloads");
	const files = yield* Files.Service;
	const live = yield* LiveDocuments.Service;
	const images = yield* FileImages.Service;
	const slots = yield* Semaphore.make(MAX_ADMITTED_EXPORTS);
	const workers = yield* Effect.acquireRelease(
		Effect.sync(
			() =>
				new Piscina<ReturnType<typeof move>, Uint8Array | ExportPictureFailure>({
					filename: new URL("./render-worker.ts", import.meta.url).href,
					minThreads: 0,
					maxThreads: 1,
					maxQueue: 1,
					idleTimeout: 30_000,
				}),
		),
		(pool) => Effect.tryPromise(() => pool.destroy()).pipe(Effect.orDie),
	);

	/**
	 * An image the file `reach` is about keeps, as a download holds it:
	 * `undefined` once it is gone, as when it was deleted with the file while
	 * it was read, or when its bytes are of no kind a file keeps, or of none of
	 * `kinds` for a download that draws only those, which leaves it out. An
	 * image kept as a kind outside `kinds` is not read.
	 */
	const keptImage =
		<P, F>(reach: ReachesFile<P, F>) =>
		(image: FileImageIds, kinds?: ReadonlySet<FileImageType>) =>
			images.read(reach, image.imageId).pipe(
				Effect.flatMap(({ contentType, stream }) =>
					isImageType(contentType) && (kinds?.has(contentType) ?? true)
						? Effect.map(Stream.runCollect(stream), (chunks) => {
								const bytes = Buffer.concat(chunks);
								const type = imageTypeOf(bytes);
								if (!type || (kinds && !kinds.has(type))) return undefined;
								const owned =
									bytes.byteLength === bytes.buffer.byteLength ? bytes : Uint8Array.from(bytes);
								return { contentType: type, bytes: owned };
							})
						: Effect.succeed(undefined),
				),
				Effect.catchTags({
					FileImageNotFound: () => Effect.succeed(undefined),
					BlobStoreUnavailable: Effect.die,
					BlobStoreRejected: Effect.die,
				}),
			);

	/**
	 * What the export of the file `reach` is about is made from, its images
	 * read: `document`, as much of the file as the export draws.
	 */
	const prepare = <P, F>(
		reach: ReachesFile<P, F>,
		file: Pick<WrittenFile, "id" | "title">,
		extension: ExportInput["format"],
		document: Node,
	) =>
		Effect.gen(function* () {
			const kind = liveDocumentKind(document);
			const kinds = extension === "pdf" && kind === "slides" ? SLIDE_PDF_IMAGE_TYPES : undefined;
			const kept = new Map<string, ExportImage>();
			const read = keptImage(reach);
			for (const [, ids] of ownImagesIn(document, { fileId: file.id })) {
				const image = yield* read(ids, kinds);
				if (image) kept.set(ids.imageId, image);
			}
			return {
				format: extension,
				kind,
				file,
				document: document.toJSON(),
				images: kept,
			} satisfies ExportInput;
		});

	const downloadAs = <P, F, E, D>(
		reach: ReachesFile<P, F>,
		extension: ExportInput["format"],
		renderFailure: (cause: unknown) => Effect.Effect<never, E>,
		drawnOf: (document: Node) => Effect.Effect<Node, D>,
	) =>
		Effect.gen(function* () {
			const format = EXPORT_FORMATS[extension];
			const shown = yield* files.summary(reach);
			if (!format.kinds.some((kind) => kind === shown.kind))
				return yield* new ResourceHidden({ resource: "file" });
			const file = { id: shown.id, title: shown.title };
			const rendered = yield* Effect.gen(function* () {
				const document = yield* live.documentAsShown(reach);
				const drawn = yield* drawnOf(document);
				const input = yield* prepare(reach, file, extension, drawn);
				const task = move({
					[valueSymbol]: input,
					[transferableSymbol]: [...input.images.values()].map((image) => image.bytes.buffer),
				});
				const result = yield* Effect.tryPromise((signal) => workers.run(task, { signal })).pipe(
					Effect.catch((error) => renderFailure(error.cause)),
				);
				if (!("_tag" in result)) return result;
				const editorSlideNumbers =
					drawn.childCount === document.childCount
						? undefined
						: document.children.flatMap((slide, index) => (isSkipped(slide) ? [] : [index + 1]));
				return yield* new SlidePictureExportFailed({
					description: result.description,
					slideNumber: editorSlideNumbers?.[result.slideNumber - 1] ?? result.slideNumber,
				});
			}).pipe(slots.withPermitsIfAvailable(1));
			if (Option.isNone(rendered)) return yield* new FileExportBusy({});
			return {
				name: `${shown.title}.${extension}`,
				contentType: format.contentType,
				bytes: rendered.value,
			} satisfies Download;
		});

	return Service.of({
		word: (reach) =>
			operation(
				"word",
				downloadAs(
					reach,
					"docx",
					(cause) => Effect.fail(new WordExportFailed({ cause })),
					Effect.succeed,
				).pipe(
					Effect.catchTags({
						DeckHtmlUnreadable: Effect.die,
						SlidePictureExportFailed: Effect.die,
					}),
				),
			),
		powerPoint: (reach) =>
			operation(
				"powerPoint",
				downloadAs(reach, "pptx", Effect.die, (deck) =>
					Effect.as(requireTablesFitPowerPoint(deck), deck),
				),
			),
		pdf: (reach) => operation("pdf", downloadAs(reach, "pdf", Effect.die, printedOf)),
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

type DownloadRefusal =
	| ResourceHidden
	| LiveDocumentUnreadable
	| DeckHtmlUnreadable
	| SlidePictureExportFailed
	| FileExportBusy;

/** A file made to save: the file's title with its format's extension, its media type and its bytes. */
export interface Download {
	readonly name: string;
	readonly contentType: string;
	readonly bytes: Uint8Array;
}

/**
 * What of `document` its PDF draws: a document whole, and a deck as it is
 * presented (`presentedDeckOf`), so a skipped slide's images aren't even
 * read, or `EverySlideSkipped` when that leaves no slide.
 */
function printedOf(document: Node): Effect.Effect<Node, EverySlideSkipped> {
	if (liveDocumentKind(document) !== "slides") return Effect.succeed(document);
	const presented = presentedDeckOf(document);
	return presented ? Effect.succeed(presented) : Effect.fail(new EverySlideSkipped({}));
}

const isImageType = Schema.is(fileImageTypeSchema);

/** An image a file keeps, for a download to hold: its bytes, and their media type. */
export interface Image {
	readonly contentType: FileImageType;
	readonly bytes: Uint8Array;
}

// One export renders while at most one other request holds a snapshot and its images.
const MAX_ADMITTED_EXPORTS = 2;
