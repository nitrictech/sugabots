import type { TextDecodeOptions } from "node:util";
import { MAX_ATTACHMENT_BYTES, mediaTypeEssence } from "@sugabots/contracts";
import type { OutputOf } from "@sugabots/contracts/operations";
import { Clock, Effect, Equal, Hash, RcMap, Semaphore, Sink, Stream } from "effect";
import type { BlobStore } from "../../blob-store/blob-store.ts";
import type { ChatFileStore } from "../../files/chat-file-store.ts";
import { MAX_IMAGE_BYTES, shownImageType } from "../tools/images.ts";
import { unreadableFileRefusal } from "../tools/unreadable-file.ts";
import { type DocumentFormat, type DocumentText, extractDocumentText } from "./document-text.ts";
import { documentLines, type LineRequest, readLines, splitLines } from "./read-lines.ts";

type ReadChatFileResult = OutputOf<"chats.readChatFile">;
type ReadFailure = ChatFileStore.FileNotFound | BlobStore.Failure;

const MAX_CONCURRENT_EXTRACTIONS = 2;
const MAX_DOCUMENT_LOADS = 4;
const MAX_CACHED_DOCUMENTS = 4;
const REUSE_DOCUMENT_MILLISECONDS = 2 * 60 * 1_000;
const DOCUMENT_TIMEOUT_MILLISECONDS = 15_000;

// Each access check supplies a fresh stream for the same immutable file.
// Share its open stream only while callers are reading that file.
class FileRead implements Equal.Equal {
	readonly file: ChatFileStore.StoredFile;
	constructor(file: ChatFileStore.StoredFile) {
		this.file = file;
	}

	[Hash.symbol]() {
		return Hash.string(this.file.id);
	}

	[Equal.symbol](other: Equal.Equal): boolean {
		return other instanceof FileRead && other.file.id === this.file.id;
	}
}

export const makeChatFileReader = Effect.gen(function* () {
	const parsers = yield* Semaphore.make(MAX_CONCURRENT_EXTRACTIONS);
	const loading = yield* Semaphore.make(MAX_DOCUMENT_LOADS);
	const documents = new Map<string, { document: DocumentText; expiresAtMilliseconds: number }>();

	const load = ({ file }: FileRead) =>
		Effect.gen(function* () {
			const deadline = (yield* Clock.currentTimeMillis) + DOCUMENT_TIMEOUT_MILLISECONDS;
			const type = mediaTypeEssence(file.contentType);
			const header = Stream.peel(file.stream, fileHeader);
			// Known text and images keep their normal streaming behavior even if the first bytes are slow.
			const [start, rest] = yield* isText(type) || type.startsWith("image/")
				? header
				: header.pipe(Effect.timeout(DOCUMENT_TIMEOUT_MILLISECONDS));
			const bytes = Effect.map(Stream.runCollect(rest), (chunks) =>
				Buffer.concat([start, ...chunks]),
			);
			// The model's image capability and line request belong to each caller.
			const imageType = shownImageType(start);
			if (imageType) return { imageType, bytes: yield* Effect.cached(bytes) };

			const format = documentSignature(file.name, start) ?? declaredDocument(file.contentType);
			if (!format) return { start, bytes: yield* Effect.cached(bytes) };
			if (file.size > MAX_ATTACHMENT_BYTES) {
				return { refused: "This document is too large to read. Upload a smaller section." };
			}
			// Bound both the downloads waiting for a parser and the parsers themselves.
			const remaining = deadline - (yield* Clock.currentTimeMillis);
			const result = yield* bytes.pipe(
				Effect.flatMap((content) => parsers.withPermit(extractDocumentText(format, content))),
				loading.withPermit,
				Effect.timeout(Math.max(0, remaining)),
			);
			if ("refused" in result) return result;

			const now = yield* Clock.currentTimeMillis;
			if (documents.size >= MAX_CACHED_DOCUMENTS) {
				const oldest = documents.keys().next();
				if (!oldest.done) documents.delete(oldest.value);
			}
			documents.set(file.id, {
				document: result,
				expiresAtMilliseconds: now + REUSE_DOCUMENT_MILLISECONDS,
			});
			return { document: result };
		});

	const active = yield* RcMap.make({
		lookup: (key: FileRead) =>
			load(key).pipe(
				Effect.catchTag("TimeoutError", () =>
					Effect.succeed({ refused: "Reading the document took too long. Try again shortly." }),
				),
			),
	});

	return <R>(
		open: Effect.Effect<ChatFileStore.StoredFile, ReadFailure>,
		request: LineRequest,
		acceptsImages: Effect.Effect<boolean, never, R>,
	): Effect.Effect<ReadChatFileResult, ChatFileStore.FileNotFound, R> =>
		Effect.gen(function* () {
			// Recheck chat membership of the file even on a cache hit.
			const file = yield* open;
			const cached = documents.get(file.id);
			if (cached && cached.expiresAtMilliseconds > (yield* Clock.currentTimeMillis))
				return readDocument(cached.document, request);
			if (cached) documents.delete(file.id);

			const source = yield* RcMap.get(active, new FileRead(file));
			if ("refused" in source) return source;
			if (source.document) return readDocument(source.document, request);
			if (source.imageType !== undefined)
				return yield* readImage(file, source.imageType, source.bytes, acceptsImages);
			return yield* readText(file.contentType, source.start, source.bytes, request);
		}).pipe(
			Effect.scoped,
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
	const result = readLines(documentLines(document.text), request);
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

function isText(type: string) {
	return type.startsWith("text/") || type === "application/json";
}

function readText(
	contentType: string,
	start: Uint8Array,
	bytes: Effect.Effect<Buffer, ReadFailure>,
	request: LineRequest,
) {
	return Effect.gen(function* () {
		const type = mediaTypeEssence(contentType);
		if (isText(type)) {
			return readLines(
				splitLines(new TextDecoder().decode(yield* bytes).replaceAll("\0", "")),
				request,
			);
		}
		// Some source files arrive as binary types. Stop at the first chunk
		// for binary data, allowing a UTF-8 character to cross the boundary.
		const refused = {
			refused: `The file is ${contentType}, not text, so it has no lines to read.`,
		};
		if (strictUtf8(start, { stream: true }) === undefined) return refused;
		const text = strictUtf8(yield* bytes);
		return text === undefined ? refused : readLines(splitLines(text), request);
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
