import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";
import { detectMediaType } from "@ai-sdk/provider-utils";
import { MAX_ATTACHMENT_BYTES, mediaTypeEssence } from "@sugabots/contracts";
import type { InputOf, OutputOf } from "@sugabots/contracts/operations";
import {
	CHAT_FILE_READ_DEFAULT_LINES,
	chatReadsContracts,
} from "@sugabots/contracts/operations/chat-reads";
import { Effect, Option, Schema, Semaphore, Stream } from "effect";
import type { BlobStore } from "../../blob-store/blob-store.ts";
import type { ChatFileStore } from "../../files/chat-file-store.ts";
import { MAX_IMAGE_BYTES, shownImageType } from "../tools/images.ts";
import { unreadableFileRefusal } from "../tools/unreadable-file.ts";
import { type LineRequest, readLines } from "./read-lines.ts";

type ReadChatFileResult = OutputOf<"chats.readChatFile">;

export const makeChatFileReader = Effect.gen(function* () {
	// A compressed PDF can expand well beyond its upload size. Read one at a time per server.
	const pdfReader = yield* Semaphore.make(1);
	return <R>(
		open: Effect.Effect<ChatFileStore.StoredFile, ChatFileStore.FileNotFound | BlobStore.Failure>,
		{
			offset = 1,
			limit = CHAT_FILE_READ_DEFAULT_LINES,
			pattern,
		}: Omit<InputOf<"chats.readChatFile">, "file" | "chat">,
		acceptsImages: Effect.Effect<boolean, never, R>,
	): Effect.Effect<ReadChatFileResult, ChatFileStore.FileNotFound, R> =>
		Effect.gen(function* () {
			const found = yield* open;
			const range = { offset, limit, pattern };
			// Refuse unsupported formats without reading the rest of the file.
			const start = Option.getOrElse(yield* Stream.runHead(found.stream), () => new Uint8Array());
			const wholeFile = Effect.flatMap(open, ({ stream }) => collect(stream));
			const imageType = shownImageType(start);
			if (imageType !== undefined) {
				if (!(yield* acceptsImages)) {
					return { refused: "The file is an image, and you can't be shown images." };
				}
				if (found.size > MAX_IMAGE_BYTES) {
					return {
						refused: `The image is ${found.size} bytes, larger than the ${MAX_IMAGE_BYTES} that can be shown.`,
					};
				}
				return {
					text: `The image ${found.name ?? found.id}.`,
					images: [{ data: (yield* wholeFile).toString("base64"), mediaType: imageType }],
				};
			}
			if (declaredText(found.contentType)) {
				// A text attachment or kept tool result may itself start with "%PDF".
				return readLines(new TextDecoder().decode(yield* wholeFile), range);
			}
			if (
				mediaTypeEssence(found.contentType) === "application/pdf" ||
				detectMediaType({ data: start, topLevelType: "application" }) === "application/pdf"
			) {
				if (found.size > MAX_ATTACHMENT_BYTES) return pdfTooLarge;
				return yield* wholeFile.pipe(
					Effect.flatMap((bytes) => readPdf(bytes, range)),
					Effect.timeoutOrElse({
						duration: PDF_TIMEOUT,
						orElse: () => Effect.succeed(pdfTooLarge),
					}),
					pdfReader.withPermit,
				);
			}
			const text = startsAsText(start) ? strictText(yield* wholeFile) : undefined;
			return text === undefined
				? { refused: `The file is ${found.contentType}, not text, so it has no lines to read.` }
				: readLines(text, range);
		}).pipe(
			Effect.catchTags({
				BlobStoreUnavailable: (error) =>
					Effect.map(unreadableFileRefusal(error), (refused) => ({ refused })),
				BlobStoreRejected: (error) =>
					Effect.map(unreadableFileRefusal(error), (refused) => ({ refused })),
			}),
		);
});

const pdfTooLarge = {
	refused: "This PDF exceeds the reading limit. Try uploading just the pages you need.",
};

export interface PdfRead {
	bytes: Uint8Array;
	range: LineRequest;
}

const PDF_TIMEOUT = "15 seconds";
const PDF_HEAP_MEGABYTES = 128;
const decodeRead = Schema.decodeUnknownSync(chatReadsContracts["chats.readChatFile"].output);

/**
 * Keep decompressed buffers outside the server process because a JavaScript heap
 * limit doesn't cover them. The child only needs its own modules and unpdf,
 * through both Bun's link and its target.
 */
function readPdf(bytes: Uint8Array, range: LineRequest) {
	return Effect.callback<ReadChatFileResult>((resume) => {
		const child = fork(new URL("./read-pdf-worker.ts", import.meta.url), {
			env: {},
			execArgv: [
				`--max-old-space-size=${PDF_HEAP_MEGABYTES}`,
				"--permission",
				`--allow-fs-read=${import.meta.dirname}`,
				`--allow-fs-read=${fileURLToPath(new URL("../../../node_modules/unpdf/", import.meta.url))}`,
				`--allow-fs-read=${fileURLToPath(new URL("../", import.meta.resolve("unpdf")))}`,
			],
			serialization: "advanced",
			stdio: ["ignore", "ignore", "ignore", "ipc"],
		});
		const failed = (cause: unknown) =>
			resume(
				Effect.as(Effect.logError("PDF reader failed", cause), {
					refused: "Couldn't read this PDF right now. Try again shortly.",
				}),
			);
		child.once("message", (message) => resume(Effect.sync(() => decodeRead(message))));
		// A failed start can emit two errors, one for starting and another for sending the file.
		child.on("error", failed);
		child.once("exit", (code, signal) => {
			if (signal === "SIGKILL" || signal === "SIGABRT") return resume(Effect.succeed(pdfTooLarge));
			failed({ code, signal });
		});
		child.send({ bytes, range } satisfies PdfRead);
		return Effect.sync(() => child.kill("SIGKILL"));
	});
}

/** Whether a file was given a text type: read as text, whatever its bytes. */
function declaredText(contentType: string): boolean {
	const essence = mediaTypeEssence(contentType);
	return essence.startsWith("text/") || essence === "application/json";
}

/**
 * Whether a file's first bytes read as text: UTF-8 without a NUL byte. Many
 * text files, such as source code, arrive with a type that says otherwise or
 * with none, so a file not declared text is judged by its bytes.
 */
function startsAsText(bytes: Uint8Array): boolean {
	if (bytes.includes(0)) return false;
	try {
		// Streaming, so a character cut off at the end of the chunk is not an error.
		new TextDecoder("utf-8", { fatal: true }).decode(bytes, { stream: true });
		return true;
	} catch {
		return false;
	}
}

/** `bytes` as UTF-8 text without a NUL byte, or undefined when they are not that. */
function strictText(bytes: Uint8Array): string | undefined {
	if (bytes.includes(0)) return undefined;
	try {
		return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
	} catch {
		return undefined;
	}
}

function collect<E>(stream: Stream.Stream<Uint8Array, E>): Effect.Effect<Buffer, E> {
	return Effect.map(Stream.runCollect(stream), (chunks) => Buffer.concat(chunks));
}
