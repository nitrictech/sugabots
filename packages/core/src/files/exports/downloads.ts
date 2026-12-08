export * as FileDownloads from "./downloads.ts";

import { MessageChannel, type MessagePort, Worker } from "node:worker_threads";
import { NodeWorker } from "@effect/platform-node";
import { type FileImageType, fileImageTypeSchema, type WrittenFile } from "@sugabots/contracts";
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
	Duration,
	Effect,
	Exit,
	Fiber,
	Layer,
	Option,
	Queue,
	RcRef,
	Schema,
	Semaphore,
	Stream,
} from "effect";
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
	exportImageIn,
	owned,
	SLIDE_PDF_IMAGE_TYPES,
} from "./render-input.ts";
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
	const renderWorker = yield* RcRef.make({
		acquire: RpcClient.make(ExportRenders).pipe(
			Effect.provideServiceEffect(
				RpcClient.Protocol,
				// A PDF waits on its download between images, so the worker renders the others meanwhile.
				RpcClient.makeProtocolWorker({ size: 1, concurrency: MAX_ADMITTED_EXPORTS }),
			),
			Effect.orDie,
		),
		idleTimeToLive: RENDER_WORKER_IDLE_TIME,
	});
	/** Where what outlives the request that started it runs: a PDF's render. */
	const scope = yield* Effect.scope;

	/**
	 * An image the file `reach` is about keeps: what an export is given of it,
	 * read whole once, and a stream that reads its bytes again, which still
	 * works after the operation ends. `undefined` when it is gone, or of no
	 * kind a file keeps, or of none of `kinds` when given.
	 */
	const exportImage =
		<P, F>(reach: ReachesFile<P, F>) =>
		(image: FileImageIds, kinds?: ReadonlySet<FileImageType>) =>
			images.read(reach, image.imageId).pipe(
				Effect.flatMap(({ contentType, stream }) => {
					if (!isImageType(contentType) || !(kinds?.has(contentType) ?? true)) {
						return Effect.succeed(undefined);
					}
					const bytes = stream.pipe(
						Stream.catchTags({ BlobStoreUnavailable: Stream.die, BlobStoreRejected: Stream.die }),
					);
					return Effect.map(wholeImage(bytes), (whole) => {
						const read = exportImageIn(whole);
						return read && (kinds?.has(read.contentType) ?? true) ? { read, bytes } : undefined;
					});
				}),
				Effect.catchTag("FileImageNotFound", () => Effect.succeed(undefined)),
			);

	/**
	 * What the export of `document` is made from: its input for the render
	 * worker, and a stream of each image's bytes by id.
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
			const streams = new Map<string, ImageStream>();
			const read = exportImage(reach);
			for (const [, ids] of ownImagesIn(document, { fileId: file.id })) {
				const image = yield* read(ids, kinds);
				if (!image) continue;
				kept.set(ids.imageId, image.read);
				streams.set(ids.imageId, image.bytes);
			}
			const input = {
				format: extension,
				kind,
				file,
				document: document.toJSON(),
				images: kept,
			} satisfies ExportInput;
			return {
				input,
				imageStream: (imageId: string) =>
					streams.get(imageId) ?? Stream.fail(new FileImageNotFound({ imageId })),
			};
		});

	/**
	 * Renders `input`'s Word or PowerPoint file with placeholders for its
	 * images, which are swapped in as it is sent. A request that goes ends the
	 * render, at the next point the renderer waits.
	 */
	const startedOffice = (
		input: ExportInput & { readonly format: "docx" | "pptx" },
		imageStream: (imageId: string) => ImageStream,
	) =>
		RcRef.get(renderWorker).pipe(
			Effect.flatMap((worker) => worker.RenderOffice(input)),
			Effect.tapErrorTag("RpcClientError", () => RcRef.invalidate(renderWorker)),
			Effect.scoped,
			Effect.map(
				(office): Started => ({
					stream: withImagesStreamedIn(office, imageStream),
					ended: Effect.void,
				}),
			),
		);

	/**
	 * `input`'s PDF as the render worker makes it, each of its bytes once the
	 * last are taken, answering its asks for its images' bytes as it goes. An
	 * image that can't be read ends the render, and fails the stream.
	 */
	const pdfBytes = (
		input: ExportInput & { readonly format: "pdf" },
		imageStream: (imageId: string) => ImageStream,
	) =>
		Stream.unwrap(
			Effect.gen(function* () {
				const worker = yield* RcRef.get(renderWorker);
				const { port1: asked, port2: images } = new MessageChannel();
				yield* Effect.addFinalizer(() => Effect.sync(() => asked.close()));
				return worker.RenderPdf({ input, images }, { streamBufferSize: 1 }).pipe(
					Stream.merge(Stream.drain(imagesAnsweredOn(asked, imageStream)), {
						haltStrategy: "left",
					}),
					Stream.tapErrorTag("RpcClientError", () => RcRef.invalidate(renderWorker)),
				);
			}),
		);

	type PdfFailure = Stream.Error<ReturnType<typeof pdfBytes>> | Cause.TimeoutError;

	/**
	 * Starts `input`'s PDF and waits for its first bytes, or for its render to
	 * fail before any. A download that goes, or takes none of its bytes for
	 * `STALLED_PDF`, ends the render.
	 */
	const startedPdf = (
		input: ExportInput & { readonly format: "pdf" },
		imageStream: (imageId: string) => ImageStream,
	) =>
		Effect.gen(function* () {
			const sent = yield* Queue.bounded<Uint8Array, PdfFailure | Cause.Done>(1);
			const render = yield* pdfBytes(input, imageStream).pipe(
				Stream.runForEach((bytes) => Queue.offer(sent, bytes).pipe(Effect.timeout(STALLED_PDF))),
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

	type StartFailure =
		| Effect.Error<ReturnType<typeof startedOffice>>
		| Effect.Error<ReturnType<typeof startedPdf>>;

	/**
	 * Runs `start` holding one of the slots, which it keeps until the export
	 * it starts has ended (`Started.ended`): `None`, without running it, when
	 * none is free. When `start` fails or is interrupted, it has left nothing
	 * running, and the slot is freed then.
	 */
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
					const { input, imageStream } = yield* prepare(reach, file, extension, drawn);
					const started: Effect.Effect<Started, StartFailure> =
						input.format === "pdf"
							? startedPdf({ ...input, format: input.format }, imageStream)
							: startedOffice({ ...input, format: input.format }, imageStream);
					return yield* started.pipe(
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
	readonly stream: Stream.Stream<Uint8Array, FileImageNotFound>;
}

/** An export under way: its bytes, as they are made, and what ends once nothing of its render is left running. */
interface Started {
	readonly stream: Stream.Stream<Uint8Array, FileImageNotFound>;
	readonly ended: Effect.Effect<void>;
}

type ImageStream = Stream.Stream<Uint8Array, FileImageNotFound>;

/** The whole of the image `stream` reads, in a buffer of its own. */
const wholeImage = (stream: ImageStream) =>
	Effect.map(Stream.runCollect(stream), (chunks) => owned(Buffer.concat(chunks)));

/**
 * Answers each image a PDF's render asks for on `port` (`ExportRenders`)
 * with its bytes, failing when one can't be read.
 */
const imagesAnsweredOn = (port: MessagePort, imageStream: (imageId: string) => ImageStream) =>
	Stream.callback<string>((asked) =>
		Effect.sync(() => port.on("message", (imageId: string) => Queue.offerUnsafe(asked, imageId))),
	).pipe(
		Stream.mapEffect((imageId) => wholeImage(imageStream(imageId))),
		Stream.tap((bytes) => Effect.sync(() => port.postMessage(bytes, [bytes.buffer]))),
	);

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

/**
 * How long a PDF's render may wait for its download to take its bytes before
 * it is ended, as when its request went before its bytes were sent, so a
 * render no one reads frees its slot.
 */
const STALLED_PDF = "60 seconds";

/**
 * How many exports may be under way at once, from reading the snapshot until
 * the render ends, which a PDF's does only once it is sent. Each holds about
 * its largest image at once: four, each of 50 MiB of images, took at most
 * 470 MiB more than the idle process, as measured.
 */
const MAX_ADMITTED_EXPORTS = 4;

// The worker keeps the fonts and renderers it has loaded until it goes unused this long.
const RENDER_WORKER_IDLE_TIME = Duration.seconds(30);
