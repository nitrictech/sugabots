import { READ_CHAT_FILE_TOOL } from "@sugabots/contracts/operations/chat-reads";
import { Effect, Stream } from "effect";
import type { BlobStore } from "../../../blob-store/blob-store.ts";
import type { ChatFileStore, FileDescription } from "../../../files/chat-file-store.ts";
import { splitLines } from "../../chats/read-chat-file-content.ts";
import { hasImages } from "../../tools/images.ts";
import type { FenceRefusal } from "../fence.ts";

/**
 * Results longer than this, as JSON, are kept as a file and the model is given
 * their start. About 12,500 tokens: the other bots we compared cap at about
 * 50 KB, and a turn resends every result it has had at each step.
 */
export const MAX_RESULT_CHARACTERS = 50_000;

/** How much of a long result the model is given to decide whether to read on. */
const PREVIEW_CHARACTERS = 2_000;

/**
 * What the model is given in place of a result too long to give it whole: its
 * start, and the file it is kept as, unless the file could not be written. Of
 * a result whose text is one field, such as an HTTP response's body, only that
 * field is kept, and the model is given the other fields as they are.
 */
export type LongResult = {
	longResult: true;
	characters: number;
	preview: string;
	note: string;
} & ({ file: string; lines: number } | { file?: never });

/**
 * `output` as the model should get it: unchanged, or past
 * `MAX_RESULT_CHARACTERS` kept as a file in the chat, with its start and how
 * to read the rest with `read_chat_file`. Only its start when the blob store
 * can't keep it.
 */
export const forModel = (
	output: unknown,
	keeping: Keeping,
): Effect.Effect<unknown, FenceRefusal> => {
	// Images reach the model as image parts rather than as text, so the limit
	// is for the rest of the result.
	if (!hasImages(output)) {
		return longResultFor(output, keeping).pipe(Effect.map((long) => long ?? output));
	}
	const { images, ...rest } = output;
	return longResultFor(rest, keeping).pipe(
		Effect.map((long) => (long ? { ...long, images } : output)),
	);
};

/**
 * Where a long result is kept: a chat's files, behind the fence of the
 * execution of the turn that made the call, which may refuse to keep it.
 */
export interface ResultFiles {
	readonly write: <E>(file: {
		chatId: string;
		toolCallId: string;
		content: BlobStore.Content<E>;
	}) => Effect.Effect<
		FileDescription,
		E | ChatFileStore.FileTooLarge | BlobStore.Failure | FenceRefusal
	>;
}

/** Where a long result is kept: the chat, and the call whose result it is. */
interface Keeping {
	files: ResultFiles;
	chatId: string;
	toolCallId: string;
}

/** What the model is given in place of `output`, or `undefined` when `output` is short enough to give whole. */
const longResultFor = (
	output: unknown,
	{ files, chatId, toolCallId }: Keeping,
): Effect.Effect<LongResult | undefined, FenceRefusal> =>
	Effect.gen(function* () {
		const sent = JSON.stringify(output) ?? "";
		if (sent.length <= MAX_RESULT_CHARACTERS) return undefined;
		// JSON escapes a string's line breaks, so a text field is kept as itself
		// to keep its lines to page through.
		const field = textField(output);
		const { text, contentType } = field
			? { text: field.text, contentType: TEXT_TYPE }
			: readableText(output);
		const keptText = field ? `its \`${field.name}\`` : "the result";
		const preview = text.slice(0, PREVIEW_CHARACTERS);
		const write = (kept: string) =>
			files.write({
				chatId,
				toolCallId,
				content: { stream: Stream.succeed(new TextEncoder().encode(kept)), contentType },
			});
		const stored = yield* write(text).pipe(
			Effect.map((file) => ({ file, kept: text, complete: true })),
			Effect.catchTag("FileTooLarge", ({ maxSize }) => {
				const kept = startWithin(text, maxSize);
				return write(kept).pipe(
					// `startWithin` keeps the file under the limit just reported.
					Effect.catchTag("FileTooLarge", Effect.die),
					Effect.map((file) => ({ file, kept, complete: false })),
				);
			}),
			Effect.catchTags({
				BlobStoreUnavailable: () => Effect.succeed(undefined),
				BlobStoreRejected: (rejected) =>
					Effect.as(
						Effect.logError("The blob store rejected keeping a tool result", rejected),
						undefined,
					),
			}),
		);
		if (!stored) {
			return {
				...field?.otherFields,
				longResult: true,
				characters: sent.length,
				preview,
				note: `The result was ${sent.length} characters, too long to give you whole, and could not be kept to read on, so \`preview\` is only the start of ${keptText}.`,
			} satisfies LongResult;
		}
		const { file, kept, complete } = stored;
		const lines = splitLines(kept).length;
		const keptAs = complete
			? `${keptText} is kept whole as file ${file.id}`
			: `the first ${lines} lines of ${keptText} are kept as file ${file.id}; the rest was too large to keep`;
		return {
			...field?.otherFields,
			longResult: true,
			file: file.id,
			characters: sent.length,
			lines,
			preview,
			note: `The result was ${sent.length} characters, too long to give you whole, so ${keptAs}, ${lines} lines, and \`preview\` is its start. Read on with ${READ_CHAT_FILE_TOOL}, by line or by searching it with a pattern, rather than calling the tool again.`,
		} satisfies LongResult;
	});

/** How long a result's other fields may be, as JSON, to be given whole beside its text field. */
const MAX_OTHER_FIELDS_CHARACTERS = PREVIEW_CHARACTERS;

/** The fields of a `LongResult`, which would overwrite a result's other fields of the same name. */
const LONG_RESULT_FIELDS = new Set([
	"longResult",
	"characters",
	"preview",
	"note",
	"file",
	"lines",
]);

/**
 * The longest string field of an object, such as an HTTP response's body or a
 * file's content, as its text, and its other fields, or `undefined` for any
 * other value or when the other fields can't be given whole beside a
 * `LongResult`'s.
 */
function textField(
	output: unknown,
): { name: string; text: string; otherFields: Record<string, unknown> } | undefined {
	if (typeof output !== "object" || output === null || Array.isArray(output)) return undefined;
	const fields = Object.entries(output);
	const [longest] = fields
		.filter((field): field is [string, string] => typeof field[1] === "string")
		.toSorted(([, a], [, b]) => b.length - a.length);
	if (!longest) return undefined;
	const [name, text] = longest;
	const otherFields = Object.fromEntries(fields.filter(([key]) => key !== name));
	if (JSON.stringify(otherFields).length > MAX_OTHER_FIELDS_CHARACTERS) return undefined;
	if (Object.keys(otherFields).some((key) => LONG_RESULT_FIELDS.has(key))) return undefined;
	return { name, text, otherFields };
}

/**
 * The result as text with lines to page through. An MCP result's text parts
 * are taken out of the JSON that wraps them, and JSON, which servers often
 * send on a single line, is pretty-printed.
 */
function readableText(output: unknown): { text: string; contentType: string } {
	const texts = typeof output === "string" ? [output] : mcpTexts(output);
	if (texts) {
		const parts = texts.map(prettyIfJson);
		return {
			text: parts.map((part) => part.text).join("\n\n"),
			contentType: parts.length === 1 && parts[0]?.json ? JSON_TYPE : TEXT_TYPE,
		};
	}
	return { text: JSON.stringify(output, null, 2), contentType: JSON_TYPE };
}

const TEXT_TYPE = "text/plain; charset=utf-8";
const JSON_TYPE = "application/json";

/** The texts of an MCP tool result made only of text parts, or `undefined` for any other value. */
function mcpTexts(output: unknown): string[] | undefined {
	if (typeof output !== "object" || output === null || !("content" in output)) return undefined;
	const { content } = output;
	if (!Array.isArray(content)) return undefined;
	const texts = content.map((part: unknown) =>
		typeof part === "object" &&
		part !== null &&
		"type" in part &&
		part.type === "text" &&
		"text" in part &&
		typeof part.text === "string"
			? part.text
			: undefined,
	);
	return texts.every((text) => text !== undefined) ? texts : undefined;
}

function prettyIfJson(text: string): { text: string; json: boolean } {
	const trimmed = text.trimStart();
	if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return { text, json: false };
	try {
		return { text: JSON.stringify(JSON.parse(text), null, 2), json: true };
	} catch {
		return { text, json: false };
	}
}

/**
 * As much of `text`'s start as fits in `maxBytes`, ending at a line break when
 * there is one.
 */
function startWithin(text: string, maxBytes: number): string {
	const bytes = new TextEncoder().encode(text);
	// A cut inside a character decodes to U+FFFD, which can take more bytes than
	// the part it replaces, so the cut moves back to where that character starts.
	let end = Math.min(maxBytes, bytes.length);
	while (end > 0 && isContinuationByte(bytes[end])) end--;
	const cut = new TextDecoder().decode(bytes.subarray(0, end));
	const lastBreak = cut.lastIndexOf("\n");
	return lastBreak > 0 ? cut.slice(0, lastBreak) : cut;
}

/** Whether `byte` continues a UTF-8 character rather than starting one. */
function isContinuationByte(byte: number | undefined): boolean {
	return byte !== undefined && (byte & 0b1100_0000) === 0b1000_0000;
}
