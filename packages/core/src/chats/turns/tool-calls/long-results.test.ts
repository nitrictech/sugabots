import type { OutputOf } from "@sugabots/contracts/operations";
import { chatFileLinesSchema } from "@sugabots/contracts/operations/chat-reads";
import { Effect, Schema, Stream } from "effect";
import { describe, expect, it } from "vitest";
import type { ChatFileStore } from "../../../files/chat-file-store.ts";
import { makeChatFileReader } from "../../chats/read-chat-file-content.ts";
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
	return Effect.runPromise(
		Effect.scoped(
			Effect.gen(function* () {
				const readChatFileContent = yield* makeChatFileReader;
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
					const page: OutputOf<"chats.readChatFile"> = yield* readChatFileContent(
						open,
						Schema.decodeSync(chatFileLinesSchema)({ offset }),
						Effect.succeed(false),
					);
					if (!("lines" in page)) throw new Error(`refused: ${JSON.stringify(page)}`);
					lines.push(...page.lines.split("\n").map((line) => line.replace(/^\d+\t/, "")));
					offset = page.continueFrom;
				}
				return lines.join("\n");
			}),
		),
	);
}

describe("a long result kept as a file", () => {
	it("keeps an HTTP response's body exactly, to read whole by paging, and gives its other fields as they are", async () => {
		const headers = { "content-type": "application/json" };
		const names = Array.from({ length: 5_000 }, (_, index) => `customer ${index}`);
		// Parsing would round this id: it is past the integers a double holds exactly.
		const body = `{"id": 9007199254740993, "names": ${JSON.stringify(names, null, 1)}}`;

		const { given, file } = await kept({ status: 200, headers, body });

		expect(file.text).toBe(body);
		expect(await readOn(file)).toBe(body);
		expect(given).toMatchObject({
			longResult: true,
			file: FILE_ID,
			status: 200,
			headers,
			lines: body.split("\n").length,
		});
		expect(given).not.toHaveProperty("body");
		expect(given.note).toContain(`its \`body\` is kept whole as file ${FILE_ID}`);
	});

	it("keeps a result whole as JSON when its other fields share names with what the model is told of the file", async () => {
		const output = { truncated: true, characters: 120_000, preview: "line\n".repeat(20_000) };

		const { given, file } = await kept(output);

		expect(file.text).toBe(JSON.stringify(output, null, 2));
		expect(given).not.toHaveProperty("truncated");
	});
});
