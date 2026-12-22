import type { OutputOf } from "@sugabots/contracts/operations";

const MAX_LINE_CHARACTERS = 2_000;
export const MAX_READ_CHARACTERS = 40_000;

export interface LineRequest {
	offset: number;
	limit: number;
	pattern: string | undefined;
}

/**
 * Up to `limit` of `text`'s lines from `offset`, numbered, or only those
 * containing `pattern`, stopping short at `MAX_READ_CHARACTERS` of JSON.
 */
export function readLines(
	text: string,
	{ offset, limit, pattern }: LineRequest,
): OutputOf<"chats.readChatFile"> {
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

/** Lines as an editor numbers them: a final newline ends the last line rather than starting another. */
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
	return `${start ? "…" : ""}${line.slice(start, end)}${remaining ? `… (${remaining} more characters)` : ""}`;
}
