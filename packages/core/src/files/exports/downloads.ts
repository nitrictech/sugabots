export * as FileDownloads from "./downloads.ts";

import {
	type FileImageType,
	fileImageTypeSchema,
	SVG_TYPE,
	type WrittenFile,
} from "@sugabots/contracts";
import {
	type DeckHtmlUnreadable,
	EverySlideSkipped,
	FileExportBusy,
	FileImageNotFound,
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
import {
	type Cause,
	Context,
	Effect,
	Exit,
	Fiber,
	Layer,
	Option,
	Queue,
	Schema,
	Semaphore,
	Stream,
} from "effect";
import { serviceOperations } from "../../database/database.ts";
import type { ReachesFile } from "../../proofs/reaches-file.ts";
import { processLayer, Tier } from "../../tiers.ts";
import { Files } from "../files.ts";
import { FileImages } from "../images.ts";
import { LiveDocuments } from "../live-documents/live-documents.ts";
import { requireTablesFitPowerPoint } from "./powerpoint-tables.ts";
import type { RenderFailure } from "./render.ts";
import {
	EXPORT_FORMATS,
	type ExportImage,
	type ExportInput,
	exportImageIn,
	MOST_DRAWN_SVG_BYTES,
	owned,
	SLIDE_PDF_IMAGE_TYPES,
} from "./render-input.ts";
import { ExportRenderer } from "./renderer.ts";
import { ownImagesIn } from "./slide-design.ts";

/**
 * The files a file members edit live downloads as, for a member to save: a
 * document as a Word file, a deck as a PowerPoint file, and either as a PDF.
 * Each is made from the file as members see it now (see
 * `LiveDocuments.documentAsShown`), with the images it keeps, and named after
 * its title. Whoever reaches the file may download it. A download is sent
 * as it is made, reading one image at a time.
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
	const renderer = yield* ExportRenderer.Service;
	// A render outlives the request that started it.
	const scope = yield* Effect.scope;

	/**
	 * What an export is given of an image, read whole, and a stream that reads
	 * it again after the operation ends: `undefined` when gone or not of `kinds`.
	 * Only a deck draws SVGs, so a document's aren't read, nor a deck's too
	 * large for it to draw.
	 */
	const exportImage =
		<P, F>(reach: ReachesFile<P, F>, drawsSvgs: boolean) =>
		(image: FileImageIds, kinds?: ReadonlySet<FileImageType>) =>
			images.read(reach, image.imageId).pipe(
				Effect.flatMap(
					({
						contentType,
						size,
						stream,
					}): Effect.Effect<ImageRead | undefined, FileImageNotFound> => {
						if (!isImageType(contentType) || !(kinds?.has(contentType) ?? true)) {
							return Effect.succeed(undefined);
						}
						if (contentType === SVG_TYPE && !drawsSvgs) return Effect.succeed(undefined);
						if (contentType === SVG_TYPE && size > MOST_DRAWN_SVG_BYTES) {
							const read: ExportImage = { contentType, bytes: undefined };
							return Effect.succeed({ read, bytes: undefined });
						}
						const bytes = stream.pipe(
							Stream.catchTags({ BlobStoreUnavailable: Stream.die, BlobStoreRejected: Stream.die }),
						);
						return Effect.map(wholeImage(bytes), (whole) => {
							const read = exportImageIn(whole);
							return read && (kinds?.has(read.contentType) ?? true) ? { read, bytes } : undefined;
						});
					},
				),
				Effect.catchTag("FileImageNotFound", () => Effect.succeed(undefined)),
			);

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
			const streams = new Map<string, ImageStream>();
			const read = exportImage(reach, kind === "slides");
			for (const [, ids] of ownImagesIn(document, { fileId: file.id })) {
				const image = yield* read(ids, kinds);
				if (!image) continue;
				kept.set(ids.imageId, image.read);
				if (image.bytes) streams.set(ids.imageId, image.bytes);
			}
			const input = {
				format: extension,
				kind,
				file,
				// ProseMirror stores attributes on null-prototype objects. RPC
				// only accepts plain records. Preserve undefined and binary values.
				document: structuredClone(document.toJSON()),
				images: kept,
			} satisfies ExportInput;
			return {
				input,
				imageBytes: (imageId: string) => {
					const stream = streams.get(imageId);
					return stream ? wholeImage(stream) : Effect.fail(new FileImageNotFound({ imageId }));
				},
			};
		});

	type RenderedFailure = RenderFailure | FileImageNotFound | Cause.TimeoutError;

	/**
	 * Waits for the file's first bytes, so a render that fails before sending
	 * any fails the request rather than the download.
	 */
	const started = (rendered: Stream.Stream<Uint8Array, RenderFailure | FileImageNotFound>) =>
		Effect.gen(function* () {
			const sent = yield* Queue.bounded<Uint8Array, RenderedFailure | Cause.Done>(1);
			const render = yield* rendered.pipe(
				Stream.runForEach((bytes) =>
					Queue.offer(sent, bytes).pipe(Effect.timeout(STALLED_DOWNLOAD)),
				),
				Effect.onExit((exit) =>
					Exit.isSuccess(exit) ? Queue.end(sent) : Queue.failCause(sent, exit.cause),
				),
				Effect.forkIn(scope),
			);
			const first = yield* Queue.take(sent).pipe(Effect.onInterrupt(() => Fiber.interrupt(render)));
			return {
				stream: Stream.concat(Stream.succeed(first), Stream.fromQueue(sent)).pipe(
					Stream.catch((error) =>
						error._tag === "FileImageNotFound" ? Stream.fail(error) : Stream.die(error),
					),
					Stream.ensuring(Fiber.interrupt(render)),
				),
				ended: Effect.asVoid(Fiber.await(render)),
			} satisfies Started;
		});

	/** Runs `start` in a free slot, held until its export has ended: `None` when none is free. */
	const slotted = <E, R>(start: Effect.Effect<Started, E, R>) =>
		Effect.uninterruptibleMask((restore) =>
			Effect.gen(function* () {
				if (!(yield* slots.takeIfAvailable(1))) return Option.none<Started>();
				const started = yield* restore(start).pipe(Effect.onError(() => slots.release(1)));
				yield* started.ended.pipe(Effect.ensuring(slots.release(1)), Effect.forkIn(scope));
				return Option.some(started);
			}),
		);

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
			const rendered = yield* slotted(
				Effect.gen(function* () {
					const document = yield* live.documentAsShown(reach);
					const drawn = yield* drawnOf(document);
					const { input, imageBytes } = yield* prepare(reach, file, extension, drawn);
					return yield* started(renderer.render(input, imageBytes)).pipe(
						Effect.catch((error): Effect.Effect<never, E | SlidePictureExportFailed> => {
							if (error._tag === "WordExportFailed") return renderFailure(error.cause);
							if (error._tag !== "SlidePictureExportFailed") return renderFailure(error);
							const editorSlideNumbers =
								drawn.childCount === document.childCount
									? undefined
									: document.children.flatMap((slide, index) =>
											isSkipped(slide) ? [] : [index + 1],
										);
							return Effect.fail(
								new SlidePictureExportFailed({
									description: error.description,
									slideNumber: editorSlideNumbers?.[error.slideNumber - 1] ?? error.slideNumber,
								}),
							);
						}),
						Effect.catchDefect(renderFailure),
					);
				}),
			);
			if (Option.isNone(rendered)) return yield* new FileExportBusy({});
			return {
				name: `${shown.title}.${extension}`,
				contentType: format.contentType,
				stream: rendered.value.stream,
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
 * With the files it reads and the images they keep and the live documents
 * they are drawn from, the one copy the process holds (see
 * `operations/layer.ts`). The renderer is the edge's to provide
 * (`ExportRenderer`).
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

/**
 * A file made to save: the file's title with its format's extension, its
 * media type and its bytes, which fail partway if an image goes while they
 * are sent.
 */
export interface Download {
	readonly name: string;
	readonly contentType: string;
	readonly stream: Stream.Stream<Uint8Array, FileImageNotFound>;
}

/** `ended` once nothing of the export's render is left running. */
interface Started {
	readonly stream: Stream.Stream<Uint8Array, FileImageNotFound>;
	readonly ended: Effect.Effect<void>;
}

type ImageStream = Stream.Stream<Uint8Array, FileImageNotFound>;

/** What an export is given of an image, and a stream that reads it again, which an SVG too large to draw has none of. */
interface ImageRead {
	readonly read: ExportImage;
	readonly bytes: ImageStream | undefined;
}

const wholeImage = (stream: ImageStream) =>
	Effect.map(Stream.runCollect(stream), (chunks) => owned(Buffer.concat(chunks)));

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

// A render whose download stops taking its bytes for this long ends, freeing its slot.
const STALLED_DOWNLOAD = "60 seconds";

// Each export holds about its largest image: four, of 50 MiB of images each, added at most 470 MiB.
const MAX_ADMITTED_EXPORTS = 4;
