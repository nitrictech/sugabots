import { fork } from "node:child_process";
import { realpathSync } from "node:fs";
import { findPackageJSON } from "node:module";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { Clock, Effect, Equal, Hash, Option, RcMap, Schema, Semaphore } from "effect";
import type { BlobStore } from "../../blob-store/blob-store.ts";
import type { ChatFileStore } from "../../files/chat-file-store.ts";

const MAX_PARSERS = 2;
const PARSER_HEAP_MEGABYTES = 128;

const parserPackages = { pdf: ["unpdf"], docx: ["jszip", "mammoth", "linkedom"] };
export type DocumentFormat = keyof typeof parserPackages;

const documentText = Schema.Union([
	Schema.Struct({ text: Schema.String, warning: Schema.optional(Schema.String) }),
	Schema.Struct({ refused: Schema.String }),
]);
export type DocumentText = typeof documentText.Type;
const decodeDocumentText = Schema.decodeUnknownOption(documentText);

interface DocumentFile {
	readonly id: string;
	readonly format: DocumentFormat;
	readonly bytes: Effect.Effect<Uint8Array, ChatFileStore.FileNotFound | BlobStore.Failure>;
	/** When to give up reading it, in milliseconds since the epoch. */
	readonly deadline: number;
}

// Equal by id alone: a file's bytes never change.
class DocumentRead implements Equal.Equal {
	readonly file: DocumentFile;
	constructor(file: DocumentFile) {
		this.file = file;
	}
	[Hash.symbol]() {
		return Hash.string(this.file.id);
	}
	[Equal.symbol](other: Equal.Equal): boolean {
		return other instanceof DocumentRead && other.file.id === this.file.id;
	}
}

/** makeDocumentReader makes a reader that parses a document once for all who ask while it is read. */
export const makeDocumentReader = Effect.gen(function* () {
	const parsers = yield* Semaphore.make(MAX_PARSERS);
	const reads = yield* RcMap.make({
		lookup: ({ file }: DocumentRead) =>
			Effect.gen(function* () {
				const remaining = file.deadline - (yield* Clock.currentTimeMillis);
				return yield* file.bytes.pipe(
					Effect.flatMap((bytes) => extractDocumentText(file.format, bytes)),
					parsers.withPermit,
					Effect.timeout(Math.max(0, remaining)),
				);
			}),
	});
	return (file: DocumentFile) => RcMap.get(reads, new DocumentRead(file));
});
export type DocumentReader = Effect.Success<typeof makeDocumentReader>;

const worker = new URL("./document-text-worker.ts", import.meta.url);

// Node checks both Bun's package link and the directory it resolves to.
function packageDirectories(name: string) {
	const manifest = findPackageJSON(name, import.meta.url);
	return manifest ? [dirname(manifest), realpathSync(dirname(manifest))] : [];
}

/**
 * extractDocumentText parses a member's document in a process of its own,
 * which can read only its parser's packages and has none of the server's
 * environment. Interrupting it ends the process.
 */
function extractDocumentText(format: DocumentFormat, bytes: Uint8Array) {
	return Effect.callback<DocumentText>((resume) => {
		const readable = [
			fileURLToPath(worker),
			...parserPackages[format].flatMap(packageDirectories),
		].map((path) => `--allow-fs-read=${path}`);
		const child = fork(worker, {
			env: {},
			execArgv: [`--max-old-space-size=${PARSER_HEAP_MEGABYTES}`, "--permission", ...readable],
			serialization: "advanced",
			stdio: ["ignore", "ignore", "ignore", "ipc"],
		});
		const failed = (cause: unknown) =>
			resume(
				Effect.as(Effect.logError("The document reader failed", { format, cause }), {
					refused: "Couldn't read this document. Ask for a smaller section or pasted text.",
				}),
			);
		child.once("message", (message) =>
			Option.match(decodeDocumentText(message), {
				onNone: () => failed("Invalid document reader response"),
				onSome: (result) => resume(Effect.succeed(result)),
			}),
		);
		// A failed start can emit two errors, one for starting and another for sending the file.
		child.on("error", failed);
		child.once("exit", (code, signal) => failed({ code, signal }));
		child.send({ format, bytes });
		return Effect.sync(() => child.kill("SIGKILL"));
	});
}
