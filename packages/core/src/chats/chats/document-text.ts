import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Effect, Option, Schema } from "effect";

const PARSER_HEAP_MEGABYTES = 128;

export type DocumentFormat = "pdf" | "docx";

const documentText = Schema.Union([
	Schema.Struct({ text: Schema.String, warning: Schema.optional(Schema.String) }),
	Schema.Struct({ refused: Schema.String }),
]);
export type DocumentText = typeof documentText.Type;
const decodeDocumentText = Schema.decodeUnknownOption(documentText);

const worker = new URL("./document-text-worker.ts", import.meta.url);
const readable = [
	worker,
	new URL("../../../node_modules/", import.meta.url),
	new URL("../../../../../node_modules/", import.meta.url),
].map((url) => `--allow-fs-read=${fileURLToPath(url)}`);

/**
 * extractDocumentText parses a member's document in a process of its own,
 * which can read only installed packages and has none of the server's
 * environment. Interrupting it ends the process.
 */
export function extractDocumentText(format: DocumentFormat, bytes: Uint8Array) {
	return Effect.callback<DocumentText>((resume) => {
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
