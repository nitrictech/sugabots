import type { OutputOf } from "@sugabots/contracts/operations";
import { Effect, Stream } from "effect";
import { describe, expect, it } from "vitest";
import type { ChatFileStore } from "../../../files/chat-file-store.ts";
import { readChatFileContent } from "../../chats/read-chat-file-content.ts";
import { forModel, type LongResult, type ResultFiles } from "./long-results.ts";

const FILE_ID = "0199a3a0-0000-7000-8000-00000000f11e";

/** What the model is given for `output`, and the file it is kept as. */
async function kept(output: unknown) {
	let file: { text: string; contentType: string } | undefined;
	const files: ResultFiles = {
		write: ({ content }) =>
			Effect.gen(function* () {
				const chunks = yield* Stream.runCollect(content.stream);
				const bytes = Buffer.concat(chunks);
				file = { text: bytes.toString("utf8"), contentType: content.contentType };
				return { id: FILE_ID, contentType: content.contentType, size: bytes.byteLength };
			}),
	};
	const given = await Effect.runPromise(
		forModel(output, { files, chatId: "chat", toolCallId: "call" }),
	);
	if (!file) throw new Error("nothing was kept");
	return { given: given as LongResult & Record<string, unknown>, file };
}

/** Every line `read_chat_file` gives, without its number, reading on from the first until the file ends. */
async function readOn(file: { text: string; contentType: string }) {
	const bytes = new TextEncoder().encode(file.text);
	const open = Effect.succeed({
		id: FILE_ID,
		name: undefined,
		contentType: file.contentType,
		size: bytes.byteLength,
		stream: Stream.succeed(bytes),
	} satisfies ChatFileStore.StoredFile);
	const lines: string[] = [];
	for (let offset: number | undefined = 1; offset !== undefined; ) {
		const page: OutputOf<"chats.readChatFile"> = await Effect.runPromise(
			readChatFileContent(open, { offset }, Effect.succeed(false)),
		);
		if (!("lines" in page)) throw new Error(`refused: ${JSON.stringify(page)}`);
		lines.push(...page.lines.split("\n").map((line) => line.replace(/^\d+\t/, "")));
		offset = page.continueFrom;
	}
	return lines.join("\n");
}

const MARKER = "MARKER-the-line-the-bot-needs";

/** Lines from `line` adding up to `characters`, with `MARKER` on its own line past the first 30,000. */
function linesWithMarker(characters: number, line: (index: number) => string) {
	const lines: string[] = [];
	let length = 0;
	let marked = false;
	for (let index = 0; length < characters; index++) {
		const next: string = !marked && length > 30_000 ? MARKER : line(index);
		marked ||= next === MARKER;
		lines.push(next);
		length += next.length + 1;
	}
	return lines.join("\n");
}

const csv = linesWithMarker(60_000, (index) => `${index},customer ${index}`);

describe("a long result kept as a file", () => {
	it.each([
		[
			"an HTTP connector's response",
			{ status: 200, headers: { "content-type": "text/csv" }, body: csv },
		],
		[
			"an HTTP connector's response with JSON on one line",
			{
				status: 200,
				headers: { "content-type": "application/json" },
				body: JSON.stringify(csv.split("\n").map((name, id) => ({ id, name }))),
			},
		],
		[
			"a file read_file read from the computer",
			{ content: linesWithMarker(60_000, (index) => `const value${index} = ${index};`) },
		],
	])("can be read whole by paging through it, from %s", async (_source, output) => {
		const { given, file } = await kept(output);

		expect(given).toMatchObject({ longResult: true, file: FILE_ID });
		const read = await readOn(file);
		expect({ characters: read.length, marker: read.includes(MARKER) }).toEqual({
			characters: file.text.length,
			marker: true,
		});
		expect(read).toBe(file.text);
	});

	it("keeps only the field holding a result's text, and gives its other fields as they are", async () => {
		const headers = { "content-type": "text/csv" };

		const { given, file } = await kept({ status: 200, headers, body: csv });

		expect(file.text).toBe(csv);
		expect(given).toMatchObject({ status: 200, headers, lines: csv.split("\n").length });
		expect(given).not.toHaveProperty("body");
		expect(given.note).toContain(`its \`body\` is kept whole as file ${FILE_ID}`);
	});
});
