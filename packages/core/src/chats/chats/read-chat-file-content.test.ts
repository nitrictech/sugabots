import { buffer } from "node:stream/consumers";
import { Effect, Fiber, Stream } from "effect";
import { TestClock } from "effect/testing";
import JSZip from "jszip";
import PDFDocument from "pdfkit";
import { describe, expect, it } from "vitest";
import { BlobStore } from "../../blob-store/blob-store.ts";
import { ChatFileStore } from "../../files/chat-file-store.ts";
import { MAX_IMAGE_BYTES } from "../tools/images.ts";
import { makeChatFileReader } from "./read-chat-file-content.ts";
import { MAX_READ_CHARACTERS } from "./read-lines.ts";

const CHAT = "0199a3a0-0000-7000-8000-000000000001";
const FILE = "0199a3a0-0000-7000-8000-0000000000f1";

/** The first bytes of every PNG file. */
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** A file in `CHAT`: its content, and the name and type it was kept with. */
interface Kept {
	content: string | Uint8Array;
	name?: string;
	contentType?: string;
}

/** The chat files `read_chat_file` reads `kept` through. */
function holding({
	content,
	name = "notes.txt",
	contentType = "text/plain; charset=utf-8",
}: Kept): Pick<ChatFileStore.Interface, "read"> {
	const bytes = typeof content === "string" ? new TextEncoder().encode(content) : content;
	return {
		read: ({ chatId, fileId }) =>
			chatId === CHAT && fileId === FILE
				? Effect.succeed({
						id: FILE,
						name,
						contentType,
						size: bytes.byteLength,
						stream: Stream.succeed(bytes),
					})
				: new ChatFileStore.FileNotFound({ fileId }),
	};
}

function readFrom(
	files: Pick<ChatFileStore.Interface, "read">,
	{ file = FILE, ...input }: { file?: string; offset?: number; limit?: number; pattern?: string },
	acceptsImages = false,
) {
	const readChatFileContent = Effect.runSync(makeChatFileReader);
	return Effect.runPromise(
		readChatFileContent(
			files.read({ chatId: CHAT, fileId: file }),
			input,
			Effect.succeed(acceptsImages),
		),
	);
}

/** `read_chat_file` over one text file holding `text`, called with `input`. */
const read = (
	text: string,
	input: { file?: string; offset?: number; limit?: number; pattern?: string },
) => readFrom(holding({ content: text }), input);

const numbered = (count: number) =>
	Array.from({ length: count }, (_, index) => `line ${index + 1}`).join("\n");

async function pdf(
	draw: (document: PDFKit.PDFDocument) => void,
	options?: PDFKit.PDFDocumentOptions,
) {
	const document = new PDFDocument(options);
	draw(document);
	document.end();
	return buffer(document);
}

describe("read_chat_file", () => {
	it("reads numbered lines from an offset, and says where to continue", async () => {
		expect(await read(numbered(10), { offset: 3, limit: 2 })).toEqual({
			lines: "3\tline 3\n4\tline 4",
			totalLines: 10,
			continueFrom: 5,
		});
	});

	it("says nothing about continuing once it reaches the end", async () => {
		expect(await read("one\r\ntwo\n", {})).toEqual({ lines: "1\tone\n2\ttwo", totalLines: 2 });
	});

	it("returns only lines containing the pattern, ignoring case", async () => {
		expect(await read("alpha\nBeta\ngamma\nbetamax", { pattern: "BETA" })).toEqual({
			lines: "2\tBeta\n4\tbetamax",
			totalLines: 4,
		});
	});

	it("shows the matching passage when it falls beyond the start of a long line", async () => {
		const body = "<p>At Contoso (Inc.), we foster&nbsp;collaboration.</p>";
		const text = `At Contoso IncX\n${"x".repeat(5_000)}${body}${"y".repeat(5_000)}`;

		const result = await read(text, { pattern: "contoso (inc.)" });

		expect(result).toMatchObject({ lines: expect.stringContaining(body), totalLines: 2 });
		expect(result).toHaveProperty("lines", expect.stringMatching(/^2\t…[^\n]+$/));
	});

	it("keeps clipped lines valid for storage when an emoji straddles the cut", async () => {
		const result = await read(`${"x".repeat(1_999)}😀 followed by text`, {});
		if (!("lines" in result)) throw new Error("refused");
		expect(result.lines.isWellFormed()).toBe(true);
	});

	it("stops short of the character limit as JSON escapes it, at a line it can continue from", async () => {
		const line = '"\\\u001b'.repeat(250);
		const text = Array.from({ length: 100 }, () => line).join("\n");

		const result = await read(text, {});

		if (!("lines" in result)) throw new Error("refused");
		expect(JSON.stringify(result.lines).length).toBeLessThanOrEqual(MAX_READ_CHARACTERS);
		expect(result.continueFrom).toBe(result.lines.split("\n").length + 1);
	});

	it("refuses an offset past the end", async () => {
		expect(await read(numbered(3), { offset: 4 })).toEqual({
			refused: "The file has 3 lines, so there is no line 4.",
		});
	});

	it("reads text whatever type it was given, and text it was told is text in any encoding", async () => {
		// A TypeScript file, which extension lookup calls an MPEG video.
		const source = holding({
			content: "const a = 1;\n",
			name: "main.ts",
			contentType: "video/mp2t",
		});
		expect(await readFrom(source, {})).toEqual({ lines: "1\tconst a = 1;", totalLines: 1 });
		// A CSV saved by Excel in Windows-1252: "café", with é as the byte E9.
		const csv = holding({
			content: new Uint8Array([0x63, 0x61, 0x66, 0xe9]),
			name: "menu.csv",
			contentType: "text/csv",
		});
		expect(await readFrom(csv, {})).toEqual({ lines: "1\tcaf�", totalLines: 1 });
	});

	it("keeps text about the PDF format readable even without a text media type", async () => {
		const notes = holding({
			content: "%PDF notes about the format",
			contentType: "application/octet-stream",
		});
		expect(await readFrom(notes, {})).toEqual({
			lines: "1\t%PDF notes about the format",
			totalLines: 1,
		});
	});

	it("shares a mislabeled PDF across simultaneous reads and rechecks access for later searches", async () => {
		const bytes = await pdf((document) =>
			document.text("Invoice 42").addPage().text("Total due $125"),
		);
		const readFile = Effect.runSync(makeChatFileReader);
		let bytesRead = 0;
		const open = Effect.succeed({
			id: FILE,
			name: "invoice.bin",
			contentType: "text/plain",
			size: bytes.length,
			stream: Stream.make(bytes.subarray(0, 3), bytes.subarray(3)).pipe(
				Stream.tap((chunk) =>
					Effect.sync(() => {
						bytesRead += chunk.length;
					}),
				),
			),
		});
		const textOnly = Effect.succeed(false);
		const [first, match] = await Promise.all([
			Effect.runPromise(readFile(open, { limit: 1 }, textOnly)),
			Effect.runPromise(readFile(open, { pattern: "total" }, textOnly)),
		]);
		expect(first).toEqual({ lines: "1\tInvoice 42", totalLines: 2, continueFrom: 2 });
		expect(match).toEqual({ lines: "2\tTotal due $125", totalLines: 2 });
		expect(await Effect.runPromise(readFile(open, { offset: 2 }, textOnly))).toEqual(match);
		expect(bytesRead).toBe(bytes.length);
		const removed = new ChatFileStore.FileNotFound({ fileId: FILE });
		expect(await Effect.runPromise(Effect.flip(readFile(removed, {}, textOnly)))).toEqual(removed);
	});

	it("keeps a warning about unreadable pages separate from search matches", async () => {
		const mixed = holding({
			contentType: "application/pdf",
			content: await pdf((document) =>
				document.text("Cover").addPage().rect(10, 10, 50, 50).fill(),
			),
		});
		expect(await readFrom(mixed, { pattern: "page" })).toMatchObject({
			lines: "",
			warning: expect.stringMatching(/page 2/i),
		});
	});

	it("keeps Word line breaks, table rows and notes and warns about omitted headers", async () => {
		const word = new JSZip();
		const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
		word.file(
			"word/document.xml",
			`<w:document xmlns:w="${namespace}">
			<w:body><w:p><w:r><w:t>Invoice 42</w:t><w:br/><w:t>Seattle</w:t><w:footnoteReference w:id="1"/></w:r></w:p>
			<w:tbl><w:tr>
				<w:tc><w:p><w:r><w:t>Total due</w:t></w:r></w:p></w:tc>
				<w:tc><w:p><w:r><w:t>$125</w:t></w:r></w:p></w:tc>
			</w:tr></w:tbl></w:body>
		</w:document>`,
		);
		word.file(
			"word/footnotes.xml",
			`<w:footnotes xmlns:w="${namespace}"><w:footnote w:id="1"><w:p><w:r><w:t>Excludes tax</w:t></w:r></w:p></w:footnote></w:footnotes>`,
		);
		word.file(
			"word/header1.xml",
			`<w:hdr xmlns:w="${namespace}"><w:p><w:r><w:t>Draft</w:t></w:r></w:p></w:hdr>`,
		);
		const invoice = holding({
			name: "invoice.docx",
			contentType: "application/octet-stream",
			content: await word.generateAsync({ type: "uint8array", compression: "DEFLATE" }),
		});
		expect(await readFrom(invoice, {})).toMatchObject({
			lines: expect.stringMatching(
				/Invoice 42\n\d+\tSeattle.*\n[\s\S]*Total due.*\$125[\s\S]*Excludes tax/,
			),
			warning: expect.stringMatching(/header/i),
		});
	});

	it("suggests a fresh copy for a broken Word document", async () => {
		const broken = holding({
			contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
			content: "broken",
		});
		expect(await readFrom(broken, {})).toEqual({ refused: expect.stringMatching(/fresh copy/i) });
	});

	it("reads three attachments requested together", async () => {
		const readFile = Effect.runSync(makeChatFileReader);
		const readInvoice = async (id: string) => {
			const bytes = await pdf((document) => document.text(id));
			const open = Effect.succeed({
				id,
				name: "invoice.pdf",
				contentType: "application/pdf",
				size: bytes.length,
				stream: Stream.succeed(bytes),
			});
			return Effect.runPromise(readFile(open, {}, Effect.succeed(false)));
		};
		const invoices = ["first", "second", "third"];
		expect(await Promise.all(invoices.map(readInvoice))).toEqual(
			invoices.map((id) => ({ lines: `1\t${id}`, totalLines: 1 })),
		);
	});

	it("bounds time spent waiting on a slow document without penalizing text files", async () => {
		const results = await Effect.runPromise(
			Effect.gen(function* () {
				const readFile = yield* makeChatFileReader;
				const slowFile = (contentType: string) => {
					const stream = Stream.concat(
						Stream.succeed(Buffer.from("Start of file ")),
						Stream.fromEffect(Effect.delay(Effect.succeed(Buffer.from("end")), "16 seconds")),
					);
					const open = Effect.succeed({
						id: contentType,
						name: "example",
						contentType,
						size: 17,
						stream,
					});
					return readFile(open, {}, Effect.succeed(false));
				};
				const requests = Effect.all([slowFile("application/pdf"), slowFile("text/plain")], {
					concurrency: "unbounded",
				});
				const pending = yield* Effect.forkChild(requests.pipe(Effect.timeout("20 seconds")));
				yield* TestClock.adjust("21 seconds");
				return yield* Fiber.join(pending);
			}).pipe(Effect.provide(TestClock.layer())),
		);
		expect(results).toEqual([
			{ refused: expect.stringMatching(/try again/i) },
			{ lines: "1\tStart of file end", totalLines: 1 },
		]);
	});

	it("suggests a searchable copy for a PDF with no selectable text", async () => {
		const drawing = holding({
			name: "drawing.pdf",
			contentType: "application/octet-stream",
			content: await pdf((document) => document.rect(10, 10, 50, 50).fill()),
		});

		expect(await readFrom(drawing, {})).toEqual({ refused: expect.stringMatching(/searchable/i) });
	});

	it("asks for an unlocked copy when the PDF needs a password", async () => {
		const locked = holding({
			name: "locked.pdf",
			contentType: "application/pdf",
			content: await pdf((document) => document.text("Private"), { userPassword: "test" }),
		});

		expect(await readFrom(locked, {})).toEqual({ refused: expect.stringMatching(/unlocked/i) });
	});

	it("explains how to replace an unreadable PDF without returning its source", async () => {
		const broken = holding({
			name: "broken.pdf",
			contentType: "application/pdf",
			content: "%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>",
		});

		expect(await readFrom(broken, {})).toEqual({ refused: expect.stringMatching(/fresh copy/i) });
	});

	it("refuses an unsupported binary file", async () => {
		const zip = holding({
			content: new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00]),
			name: "archive.zip",
			contentType: "application/zip",
		});
		const notUtf8 = holding({
			content: new Uint8Array([0xc3, 0x28]),
			name: "data.bin",
			contentType: "application/octet-stream",
		});

		expect(await readFrom(zip, {})).toEqual({
			refused: "The file is application/zip, not text, so it has no lines to read.",
		});
		expect(await readFrom(notUtf8, {})).toHaveProperty("refused");
	});

	it("shows an image as the type its bytes are, whatever type it was given", async () => {
		const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);
		const png = new Uint8Array(PNG);
		const shown = (content: Uint8Array, contentType: string) =>
			readFrom(holding({ content, name: "chart.png", contentType }), {}, true);

		expect(await shown(jpeg, "image/png")).toEqual({
			text: "The image chart.png.",
			images: [{ data: Buffer.from(jpeg).toString("base64"), mediaType: "image/jpeg" }],
		});
		expect(await shown(png, "application/octet-stream")).toMatchObject({
			images: [{ mediaType: "image/png" }],
		});
	});

	it("refuses an image to a model that can't see one, or one too large to show", async () => {
		const large = new Uint8Array(MAX_IMAGE_BYTES + 1);
		large.set(PNG);

		expect(
			await readFrom(
				holding({ content: new Uint8Array(PNG), contentType: "image/png" }),
				{},
				false,
			),
		).toEqual({ refused: "The file is an image, and you can't be shown images." });
		expect(await readFrom(holding({ content: large, contentType: "image/png" }), {}, true)).toEqual(
			{
				refused: `The image is ${MAX_IMAGE_BYTES + 1} bytes, larger than the ${MAX_IMAGE_BYTES} that can be shown.`,
			},
		);
	});

	it("refuses, so the model can try again, while the blob store can't be reached", async () => {
		const unreachable: Pick<ChatFileStore.Interface, "read"> = {
			read: () =>
				new BlobStore.Unavailable({ operation: "get", provider: "postgres", cause: "offline" }),
		};

		expect(await readFrom(unreachable, {})).toEqual({
			refused: "The file can't be read right now. Try again shortly.",
		});
	});

	it("refuses without suggesting another try when the blob store rejects reading", async () => {
		const rejecting: Pick<ChatFileStore.Interface, "read"> = {
			read: () =>
				new BlobStore.Rejected({ operation: "get", provider: "postgres", cause: "denied" }),
		};

		expect(await readFrom(rejecting, {})).toEqual({
			refused: "Files can't be read in this server.",
		});
	});
});
