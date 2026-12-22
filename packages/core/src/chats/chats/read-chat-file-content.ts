import type { TextDecodeOptions } from "node:util";
import { MAX_ATTACHMENT_BYTES, mediaTypeEssence } from "@sugabots/contracts";
import type { OutputOf } from "@sugabots/contracts/operations";
import { Cache, Effect, Semaphore, Sink, Stream, SynchronizedRef } from "effect";
import type { BlobStore } from "../../blob-store/blob-store.ts";
import type { ChatFileStore } from "../../files/chat-file-store.ts";
import { MAX_IMAGE_BYTES, shownImageType } from "../tools/images.ts";
import { unreadableFileRefusal } from "../tools/unreadable-file.ts";
import { type DocumentFormat, type DocumentText, extractDocumentText } from "./document-text.ts";
import { type LineRequest, readLines } from "./read-lines.ts";

type ReadChatFileResult = OutputOf<"chats.readChatFile">;
type ReadFailure = ChatFileStore.FileNotFound | BlobStore.Failure;

const MAX_CONCURRENT_EXTRACTIONS = 2;
const MAX_DOCUMENT_LOADS = 4;
const DOCUMENT_TIMEOUT = "15 seconds";

type Content = ReadChatFileResult | { document: DocumentText };

export const makeChatFileReader = Effect.gen(function* () {
	const parsers = yield* Semaphore.make(MAX_CONCURRENT_EXTRACTIONS);
	// Allow downloads to overlap parsing without accumulating whole attachments in memory.
	const loading = yield* Semaphore.make(MAX_DOCUMENT_LOADS);
	const withinDocumentLimits = <A, E, R>(work: Effect.Effect<A, E, R>) =>
		work.pipe(
			loading.withPermit,
			Effect.timeoutOrElse({
				duration: DOCUMENT_TIMEOUT,
				orElse: () =>
					Effect.succeed({ refused: "Reading the document took too long. Try again shortly." }),
			}),
		);
	// A sent attachment is immutable. Share the first read by id and retain
	// only extracted text, at most 32 MB across four documents.
	const documents = yield* Cache.make({
		capacity: 4,
		timeToLive: "2 minutes",
		lookup: (_fileId: string) => SynchronizedRef.make<DocumentText | undefined>(undefined),
	});

	const readSource = <R>(
		file: ChatFileStore.StoredFile,
		declared: DocumentFormat | undefined,
		request: LineRequest,
		acceptsImages: Effect.Effect<boolean, never, R>,
	) =>
		Effect.gen(function* () {
			const [start, rest] = yield* Stream.peel(file.stream, fileHeader);
			const bytes = Effect.map(Stream.runCollect(rest), (chunks) =>
				Buffer.concat([start, ...chunks]),
			);
			const imageType = shownImageType(start);
			if (imageType) return yield* readImage(file, imageType, bytes, acceptsImages);

			const format = documentSignature(file.name, start) ?? declared;
			if (!format) return yield* readText(file.contentType, start, bytes, request);
			if (file.size > MAX_ATTACHMENT_BYTES) {
				return { refused: "This document is too large to read. Upload a smaller section." };
			}
			const parse = Effect.flatMap(bytes, (content) =>
				parsers.withPermit(extractDocumentText(format, content)),
			);
			// A mislabeled document becomes recognizable only after reading its header.
			const result = yield* declared ? parse : withinDocumentLimits(parse);
			return "refused" in result ? result : { document: result };
		}).pipe(Effect.scoped);

	return <R>(
		open: Effect.Effect<ChatFileStore.StoredFile, ReadFailure>,
		request: LineRequest,
		acceptsImages: Effect.Effect<boolean, never, R>,
	): Effect.Effect<ReadChatFileResult, ChatFileStore.FileNotFound, R> =>
		Effect.gen(function* () {
			// Recheck chat membership of the file even on a cache hit.
			const file = yield* open;
			const declared = declaredDocument(file.contentType);
			const entry = yield* Cache.get(documents, file.id);
			const read = SynchronizedRef.modifyEffect(entry, (cached) => {
				const content: Effect.Effect<Content, ReadFailure, R> = cached
					? Effect.succeed({ document: cached })
					: readSource(file, declared, request, acceptsImages);
				return Effect.map(
					content,
					(value) => [value, "document" in value ? value.document : undefined] as const,
				);
			});
			const result = yield* declared ? withinDocumentLimits(read) : read;
			if ("document" in result) return readDocument(result.document, request);
			return result;
		}).pipe(
			Effect.catchTags({
				BlobStoreUnavailable: (error) =>
					Effect.map(unreadableFileRefusal(error), (refused) => ({ refused })),
				BlobStoreRejected: (error) =>
					Effect.map(unreadableFileRefusal(error), (refused) => ({ refused })),
			}),
		);
});

// A WebP signature needs 12 bytes, which can span several stream chunks.
const HEADER_BYTES = 12;
const fileHeader = Sink.reduceWhile<Uint8Array, Uint8Array>(
	() => new Uint8Array(),
	(start) => start.length < HEADER_BYTES,
	(start, chunk) => (start.length ? Buffer.concat([start, chunk]) : chunk),
);

function documentSignature(
	name: string | undefined,
	start: Uint8Array,
): DocumentFormat | undefined {
	// Kept tool results have no name. Even an exact PDF header can be part of their text.
	if (!name) return undefined;
	const header = Buffer.from(start.subarray(0, HEADER_BYTES)).toString("latin1");
	if (/^%PDF-\d\.\d[\r\n]/.test(header)) return "pdf";
	if (header.startsWith("PK\x03\x04") && name.toLowerCase().endsWith(".docx")) return "docx";
	return undefined;
}

function declaredDocument(contentType: string): DocumentFormat | undefined {
	const type = mediaTypeEssence(contentType);
	if (type === "application/pdf") return "pdf";
	if (type === "application/vnd.openxmlformats-officedocument.wordprocessingml.document")
		return "docx";
	return undefined;
}

function readDocument(document: DocumentText, request: LineRequest) {
	const result = readLines(document.text, request);
	return document.warning && "lines" in result ? { ...result, warning: document.warning } : result;
}

function readImage<R>(
	file: ChatFileStore.StoredFile,
	imageType: string,
	bytes: Effect.Effect<Buffer, ReadFailure>,
	acceptsImages: Effect.Effect<boolean, never, R>,
) {
	return Effect.gen(function* () {
		if (!(yield* acceptsImages)) {
			return { refused: "The file is an image, and you can't be shown images." };
		}
		if (file.size > MAX_IMAGE_BYTES) {
			return {
				refused: `The image is ${file.size} bytes, larger than the ${MAX_IMAGE_BYTES} that can be shown.`,
			};
		}
		return {
			text: `The image ${file.name ?? file.id}.`,
			images: [{ data: (yield* bytes).toString("base64"), mediaType: imageType }],
		};
	});
}

function readText(
	contentType: string,
	start: Uint8Array,
	bytes: Effect.Effect<Buffer, ReadFailure>,
	request: LineRequest,
) {
	return Effect.gen(function* () {
		const type = mediaTypeEssence(contentType);
		if (type.startsWith("text/") || type === "application/json") {
			return readLines(new TextDecoder().decode(yield* bytes).replaceAll("\0", ""), request);
		}
		// Some source files arrive as binary types. Stop at the first chunk
		// for binary data, allowing a UTF-8 character to cross the boundary.
		const refused = {
			refused: `The file is ${contentType}, not text, so it has no lines to read.`,
		};
		if (strictUtf8(start, { stream: true }) === undefined) return refused;
		const text = strictUtf8(yield* bytes);
		return text === undefined ? refused : readLines(text, request);
	});
}

function strictUtf8(bytes: Uint8Array, options?: TextDecodeOptions): string | undefined {
	if (bytes.includes(0)) return undefined;
	try {
		return new TextDecoder("utf-8", { fatal: true }).decode(bytes, options);
	} catch {
		return undefined;
	}
}
