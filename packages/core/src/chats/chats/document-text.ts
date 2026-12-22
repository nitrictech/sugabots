import { fork } from "node:child_process";
import { realpathSync } from "node:fs";
import { findPackageJSON } from "node:module";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { Effect, Option, Schema } from "effect";

const MAX_TEXT_CHARACTERS = 4_000_000;
const PARSER_HEAP_MEGABYTES = 128;

const parserPackages = { pdf: ["unpdf"], docx: ["jszip", "mammoth", "linkedom"] };
export type DocumentFormat = keyof typeof parserPackages;

export interface ExtractionRequest {
	format: DocumentFormat;
	bytes: Uint8Array;
	maxCharacters: number;
}

const documentText = Schema.Struct({
	text: Schema.String.check(Schema.isMaxLength(MAX_TEXT_CHARACTERS)),
	warning: Schema.optional(Schema.String.check(Schema.isMaxLength(6_000))),
});
export type DocumentText = typeof documentText.Type;

const extraction = Schema.Union([
	documentText,
	Schema.Struct({ refused: Schema.String.check(Schema.isMaxLength(500)) }),
]);
export type Extraction = typeof extraction.Type;
const decodeExtraction = Schema.decodeUnknownOption(extraction);

const worker = new URL("./document-text-worker.ts", import.meta.url);

// Node checks both Bun's package link and the directory it resolves to.
function allowPackage(name: string) {
	const manifest = findPackageJSON(name, import.meta.url);
	if (!manifest) return [];
	const root = dirname(manifest);
	return [root, realpathSync(root)].map((path) => `--allow-fs-read=${path}`);
}

/**
 * extractDocumentText runs one parser in a separate process. Decompression
 * can allocate buffers outside the JavaScript heap. Ending the process
 * releases those buffers even if parsing stalls.
 */
export function extractDocumentText(format: DocumentFormat, bytes: Uint8Array) {
	return Effect.callback<Extraction>((resume) => {
		const child = fork(worker, {
			env: {},
			execArgv: [
				`--max-old-space-size=${PARSER_HEAP_MEGABYTES}`,
				"--permission",
				`--allow-fs-read=${fileURLToPath(worker)}`,
				...parserPackages[format].flatMap(allowPackage),
			],
			serialization: "advanced",
			stdio: ["ignore", "ignore", "ignore", "ipc"],
		});
		const failed = (cause: unknown) =>
			resume(
				Effect.as(Effect.logError("Document reader failed", { format, cause }), {
					refused: "Couldn't read this document right now. Try again shortly.",
				}),
			);
		child.once("message", (message) => {
			const result = decodeExtraction(message);
			if (Option.isNone(result)) return failed("Invalid document reader response");
			resume(Effect.succeed(result.value));
		});
		// A failed start can emit two errors, one for starting and another for sending the file.
		child.on("error", failed);
		child.once("exit", (code, signal) => {
			if (signal === "SIGABRT") {
				return resume(
					Effect.succeed({
						refused: "This document exceeded the reader's memory limit. Upload a smaller section.",
					}),
				);
			}
			failed({ code, signal });
		});
		child.send({ format, bytes, maxCharacters: MAX_TEXT_CHARACTERS } satisfies ExtractionRequest);
		return Effect.sync(() => child.kill("SIGKILL"));
	});
}
