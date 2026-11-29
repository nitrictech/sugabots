export * as FileDownloads from "./downloads.ts";

import {
	type FileImageType,
	fileImageTypeSchema,
	imageTypeOf,
	type LiveFileKind,
	type WrittenFile,
} from "@sugabots/contracts";
import type {
	DeckHtmlUnreadable,
	LiveDocumentUnreadable,
	WordExportFailed,
} from "@sugabots/contracts/errors/files";
import { ResourceHidden } from "@sugabots/contracts/errors/proofs";
import type { FileImageIds } from "@sugabots/contracts/http";
import type { Node } from "@tiptap/pm/model";
import { Context, Effect, Layer, Schema, Stream } from "effect";
import { serviceOperations } from "../../database/database.ts";
import { Ids } from "../../ids/ids.ts";
import type { ReachesFile } from "../../proofs/reaches-file.ts";
import { processLayer, Tier } from "../../tiers.ts";
import { Files } from "../files.ts";
import { FileImages } from "../images.ts";
import { LiveDocuments } from "../live-documents/live-documents.ts";
import { PDF_CONTENT_TYPE, pdfFileOf } from "./pdf.ts";
import { appFonts } from "./pdf-fonts.ts";
import { POWERPOINT_CONTENT_TYPE, powerPointFileOf } from "./powerpoint.ts";
import { WORD_CONTENT_TYPE, wordFileOf } from "./word.ts";

/**
 * The files a file members edit live downloads as, for a member to save: a
 * markdown file as a Word file, and a deck as a PowerPoint file or a PDF.
 * Each is made from the file as members see it now (see
 * `LiveDocuments.documentAsShown`), with the images it keeps, and named after
 * its title. Whoever reaches the file may download it.
 */
export interface Interface {
	/** The markdown file `reach` is about as a Word file; any other kind is hidden. */
	readonly word: <P, F>(
		reach: ReachesFile<P, F>,
	) => Effect.Effect<Download, ResourceHidden | LiveDocumentUnreadable | WordExportFailed>;
	/**
	 * The deck `reach` is about as a PowerPoint file; any other kind is hidden.
	 * Fails with `LiveDocumentUnreadable` for a live deck holding what no deck
	 * can, and with `DeckHtmlUnreadable` for a deck nobody has opened whose last
	 * version can't be read whole.
	 */
	readonly powerPoint: <P, F>(reach: ReachesFile<P, F>) => Effect.Effect<Download, DeckRefusal>;
	/** The deck `reach` is about as a PDF, a page for each slide, failing as `powerPoint` does. */
	readonly pdf: <P, F>(reach: ReachesFile<P, F>) => Effect.Effect<Download, DeckRefusal>;
}

export class Service extends Context.Service<Service, Interface>()("@sugabots/core/FileDownloads") {
	declare readonly [Tier]: "process";
}

export const make = Effect.gen(function* () {
	const operation = yield* serviceOperations<Interface>("FileDownloads");
	const files = yield* Files.Service;
	const live = yield* LiveDocuments.Service;
	const images = yield* FileImages.Service;
	const ids = yield* Ids.Service;
	// Read as a deck first needs them, and kept for every deck after, as this is built once for the process.
	const fonts = appFonts();

	/**
	 * An image the file `reach` is about keeps, as a download holds it:
	 * `undefined` once it is gone, as when it was deleted with the file while
	 * it was read, or when its bytes are of no kind a file keeps, or of none of
	 * `kinds` for a download that draws only those, which leaves it out. An
	 * image kept as a kind outside `kinds` is not read.
	 */
	const keptImage =
		<P, F>(reach: ReachesFile<P, F>) =>
		(
			image: FileImageIds,
			kinds?: ReadonlySet<FileImageType>,
		): Effect.Effect<DownloadImage | undefined, ResourceHidden> =>
			images.read(reach, image.imageId).pipe(
				Effect.flatMap(({ contentType, stream }) =>
					isImageType(contentType) && (kinds?.has(contentType) ?? true)
						? Effect.map(Stream.runCollect(stream), (chunks) => {
								const bytes = Buffer.concat(chunks);
								const type = imageTypeOf(bytes);
								return type && (kinds?.has(type) ?? true)
									? { contentType: type, bytes }
									: undefined;
							})
						: Effect.succeed(undefined),
				),
				Effect.catchTags({
					FileImageNotFound: () => Effect.succeed(undefined),
					BlobStoreUnavailable: Effect.die,
					BlobStoreRejected: Effect.die,
				}),
			);

	/** The file `reach` is about as `format`, when it is of the kind that downloads as it; hidden otherwise. */
	const downloadAs = <P, F, E>(reach: ReachesFile<P, F>, format: Format<E>) =>
		Effect.gen(function* () {
			const shown = yield* files.summary(reach);
			if (shown.kind !== format.kind) return yield* new ResourceHidden({ resource: "file" });
			const document = yield* live.documentAsShown(reach);
			const bytes = yield* format
				.fileOf(shown, document, keptImage(reach))
				.pipe(Effect.provideService(Ids.Service, ids));
			return {
				name: `${shown.title}.${format.extension}`,
				contentType: format.contentType,
				bytes,
			} satisfies Download;
		});

	const powerPoint: Format = {
		kind: "slides",
		contentType: POWERPOINT_CONTENT_TYPE,
		extension: "pptx",
		fileOf: (file, deck, imageOf) => powerPointFileOf(fonts, file, deck, imageOf),
	};

	const pdf: Format = {
		kind: "slides",
		contentType: PDF_CONTENT_TYPE,
		extension: "pdf",
		fileOf: (file, deck, imageOf) => pdfFileOf(fonts, file, deck, imageOf),
	};

	return Service.of({
		word: (reach) =>
			operation(
				"word",
				downloadAs(reach, WORD).pipe(Effect.catchTag("DeckHtmlUnreadable", Effect.die)),
			),
		powerPoint: (reach) => operation("powerPoint", downloadAs(reach, powerPoint)),
		pdf: (reach) => operation("pdf", downloadAs(reach, pdf)),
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

/** Why a deck can't be downloaded (see `Interface.powerPoint`). */
type DeckRefusal = ResourceHidden | LiveDocumentUnreadable | DeckHtmlUnreadable;

/** A file made to save: the file's title with its format's extension, its media type and its bytes. */
export interface Download {
	readonly name: string;
	readonly contentType: string;
	readonly bytes: Uint8Array;
}

const isImageType = Schema.is(fileImageTypeSchema);

/** An image a file keeps, for a download to hold: its bytes, and their media type. */
interface DownloadImage {
	readonly contentType: FileImageType;
	readonly bytes: Uint8Array;
}

/**
 * What a file of one kind downloads as: its media type and extension, and how
 * it is made from the document members see and the images the file keeps,
 * asking for an image only of the kinds it draws when it draws only some.
 */
interface Format<E = never> {
	readonly kind: LiveFileKind;
	readonly contentType: string;
	readonly extension: string;
	readonly fileOf: (
		file: Pick<WrittenFile, "id" | "title">,
		document: Node,
		imageOf: (
			image: FileImageIds,
			kinds?: ReadonlySet<FileImageType>,
		) => Effect.Effect<DownloadImage | undefined, ResourceHidden>,
	) => Effect.Effect<Uint8Array, ResourceHidden | E, Ids.Service>;
}

const WORD: Format<WordExportFailed> = {
	kind: "markdown",
	contentType: WORD_CONTENT_TYPE,
	extension: "docx",
	fileOf: wordFileOf,
};
