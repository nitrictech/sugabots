import type { InputOf, OutputOf } from "@sugabots/contracts/operations";
import { CHAT_FILE_READ_DEFAULT_LINES } from "@sugabots/contracts/operations/chat-reads";

const MAX_LINE_CHARACTERS = 2_000;
export const MAX_READ_CHARACTERS = 40_000;

export type LineRequest = Omit<InputOf<"chats.readChatFile">, "file" | "chat">;

/**
 * readLines numbers lines from offset and includes only matches when given a pattern.
 * The JSON for the returned lines fits in MAX_READ_CHARACTERS.
 */
export function readLines(
	text: string,
	{ offset = 1, limit = CHAT_FILE_READ_DEFAULT_LINES, pattern }: LineRequest,
): Exclude<OutputOf<"chats.readChatFile">, { images: unknown }> {
	const lines = splitLines(text);
	if (offset > lines.length) {
		return { refused: `The file has ${lines.length} lines, so there is no line ${offset}.` };
	}
	const search = pattern ? new RegExp(RegExp.escape(pattern), "iu") : undefined;
	const read: string[] = [];
	let characters = 0;
	for (let index = offset - 1; index < lines.length; index++) {
		const line = lines[index] ?? "";
		const match = search?.exec(line);
		if (search && !match) continue;
		const numbered = `${index + 1}\t${clip(line, match)}`;
		// Escaping can double a line of quotes or backslashes. The quotes
		// `JSON.stringify` adds count for the escaped newline that joins it.
		const escapedCharacters = JSON.stringify(numbered).length;
		const full = read.length === limit || characters + escapedCharacters > MAX_READ_CHARACTERS;
		if (full) {
			return { lines: read.join("\n"), totalLines: lines.length, continueFrom: index + 1 };
		}
		read.push(numbered);
		characters += escapedCharacters;
	}
	return { lines: read.join("\n"), totalLines: lines.length };
}

/** splitLines treats a final newline as the end of the last line. */
export function splitLines(text: string): string[] {
	if (text === "") return [];
	const lines = text.split(/\r?\n/);
	return text.endsWith("\n") ? lines.slice(0, -1) : lines;
}

function clip(line: string, match: RegExpExecArray | null | undefined): string {
	if (line.length <= MAX_LINE_CHARACTERS) return line;
	let start = 0;
	if (match && match.index + match[0].length > MAX_LINE_CHARACTERS) {
		const context = Math.floor((MAX_LINE_CHARACTERS - match[0].length) / 2);
		start = Math.min(match.index - context, line.length - MAX_LINE_CHARACTERS);
	}
	const end = start + MAX_LINE_CHARACTERS;
	const remaining = line.length - end;
	// Either edge of the excerpt can split a surrogate pair, which jsonb rejects.
	const excerpt = line.slice(start, end).toWellFormed();
	return `${start ? "…" : ""}${excerpt}${remaining ? `… (${remaining} more characters)` : ""}`;
}
