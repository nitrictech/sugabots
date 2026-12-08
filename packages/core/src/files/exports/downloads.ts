export * as FileDownloads from "./downloads.ts";

import { Worker } from "node:worker_threads";
import { NodeWorker } from "@effect/platform-node";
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
import { Context, Duration, Effect, Layer, Option, RcRef, Schema, Semaphore, Stream } from "effect";
import { RpcClient } from "effect/rpc";
import { serviceOperations } from "../../database/database.ts";
import type { ReachesFile } from "../../proofs/reaches-file.ts";
import { processLayer, Tier } from "../../tiers.ts";
import { Files } from "../files.ts";
import { FileImages } from "../images.ts";
import { LiveDocuments } from "../live-documents/live-documents.ts";
import { withImagesStreamedIn } from "./package-images.ts";
import { requireTablesFitPowerPoint } from "./powerpoint-tables.ts";
import {
	EXPORT_FORMATS,
	type ExportImage,
	type ExportInput,
	ExportRenders,
	officeImageIn,
	SLIDE_PDF_IMAGE_TYPES,
} from "./render-input.ts";
import { ownImagesIn } from "./slide-design.ts";

/**
 * The files a file members edit live downloads as, for a member to save: a
 * document as a Word file, a deck as a PowerPoint file, and either as a PDF.
 * Each is made from the file as members see it now (see
 * `LiveDocuments.documentAsShown`), with the images it keeps, and named after
 * its title. Whoever reaches the file may download it. A Word or PowerPoint
 * file is sent as it is made, reading one image at a time.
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
	const renderWorker = yield* RcRef.make({
		acquire: RpcClient.make(ExportRenders).pipe(
			Effect.provideServiceEffect(RpcClient.Protocol, RpcClient.makeProtocolWorker({ size: 1 })),
			Effect.orDie,
		),
		idleTimeToLive: RENDER_WORKER_IDLE_TIME,
	});
	// One render at a time has the worker. The renderers can't stop partway, so a
	// cancelled render, or one whose worker failed, ends that worker, and the next
	// render waits for it to go before starting another.
	const workerTurn = yield* Semaphore.make(1);
	const render = (input: ExportInput) =>
		RcRef.get(renderWorker).pipe(
			Effect.flatMap((worker) => worker.RenderExport(input)),
			Effect.onInterrupt(() => RcRef.invalidate(renderWorker)),
			Effect.tapErrorTag("RpcClientError", () => RcRef.invalidate(renderWorker)),
			Effect.scoped,
			workerTurn.withPermits(1),
		);

	/**
	 * An image the file `reach` is about keeps, as a download holds it:
	 * `undefined` once it is gone, as when it was deleted with the file while
	 * it was read, or when its bytes are of no kind a file keeps, or of none of
	 * `kinds` for a download that draws only those, which leaves it out. An
	 * image kept as a kind outside `kinds` is not read. Also gives a stream
	 * that reads its bytes again, which still works after the operation ends.
	 */
	const keptImage =
		<P, F>(reach: ReachesFile<P, F>) =>
		(image: FileImageIds, kinds?: ReadonlySet<FileImageType>) =>
			images.read(reach, image.imageId).pipe(
				Effect.flatMap(({ contentType, stream }) => {
					const again = stream.pipe(
						Stream.catchTags({ BlobStoreUnavailable: Stream.die, BlobStoreRejected: Stream.die }),
					);
					return isImageType(contentType) && (kinds?.has(contentType) ?? true)
						? Effect.map(Stream.runCollect(again), (chunks) => {
								const bytes = Buffer.concat(chunks);
								const type = imageTypeOf(bytes);
								if (!type || (kinds && !kinds.has(type))) return undefined;
								const owned =
									bytes.byteLength === bytes.buffer.byteLength ? bytes : Uint8Array.from(bytes);
								return { whole: { contentType: type, bytes: owned }, stream: again };
							})
						: Effect.succeed(undefined);
				}),
				Effect.catchTag("FileImageNotFound", () => Effect.succeed(undefined)),
			);

	/**
	 * What the export of the file `reach` is about is made from, its images
	 * read: `document`, as much of the file as the export draws. For a Word or
	 * PowerPoint file, also a stream of each image's bytes by id.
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
			const read = keptImage(reach);
			const streams = new Map<string, ImageStream>();
			const imagesAs = <Image>(given: (whole: ExportImage) => Image | undefined) =>
				Effect.gen(function* () {
					const images = new Map<string, Image>();
					for (const [, ids] of ownImagesIn(document, { fileId: file.id })) {
						const kept = yield* read(ids, kinds);
						const image = kept && given(kept.whole);
						if (!kept || !image) continue;
						images.set(ids.imageId, image);
						streams.set(ids.imageId, kept.stream);
					}
					return images;
				});
			const snapshot = { kind, file, document: document.toJSON() };
			const input: ExportInput =
				extension === "pdf"
					? { ...snapshot, format: extension, images: yield* imagesAs((whole) => whole) }
					: {
							...snapshot,
							format: extension,
							images: yield* imagesAs((whole) => officeImageIn(whole.bytes)),
						};
			const imageStream = (imageId: string) =>
				streams.get(imageId) ?? Stream.fail(new FileImageNotFound({ imageId }));
			return { input, imageStream };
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
				const { input, imageStream } = yield* prepare(reach, file, extension, drawn);
				const result = yield* render(input).pipe(
					Effect.catchTags({
						SlidePictureExportFailed: ({ description, slideNumber }) => {
							const editorSlideNumbers =
								drawn.childCount === document.childCount
									? undefined
									: document.children.flatMap((slide, index) =>
											isSkipped(slide) ? [] : [index + 1],
										);
							return Effect.fail(
								new SlidePictureExportFailed({
									description,
									slideNumber: editorSlideNumbers?.[slideNumber - 1] ?? slideNumber,
								}),
							);
						},
						WordExportFailed: ({ cause }) => renderFailure(cause),
						RpcClientError: renderFailure,
					}),
					Effect.catchDefect(renderFailure),
				);
				return result instanceof Uint8Array
					? { stream: Stream.succeed(result), size: result.byteLength }
					: { stream: withImagesStreamedIn(result, imageStream) };
			}).pipe(slots.withPermitsIfAvailable(1));
			if (Option.isNone(rendered)) return yield* new FileExportBusy({});
			return {
				name: `${shown.title}.${extension}`,
				contentType: format.contentType,
				size: rendered.value.size,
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
 * With the files it reads and the images they keep, the live documents they
 * are drawn from and the worker they are drawn in, the one copy the process
 * holds (see `operations/layer.ts`).
 */
export const layer = layerNoDeps.pipe(
	Layer.provide(
		Layer.mergeAll(
			Files.layer,
			FileImages.layer,
			LiveDocuments.layer,
			NodeWorker.layer(() => new Worker(new URL("./render-worker.ts", import.meta.url))),
		),
	),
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
	/** In bytes, when known before it is sent, as a PDF's is. */
	readonly size?: number;
	readonly stream: Stream.Stream<Uint8Array, FileImageNotFound>;
}

type ImageStream = Stream.Stream<Uint8Array, FileImageNotFound>;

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

// The worker keeps the fonts and renderers it has loaded until it goes unused this long.
const RENDER_WORKER_IDLE_TIME = Duration.seconds(30);
