import { buffer } from "node:stream/consumers";
import { chatFileLinesSchema } from "@sugabots/contracts/operations/chat-reads";
import { Effect, Exit, Fiber, Schema, Scope, Stream } from "effect";
import { TestClock } from "effect/testing";
import JSZip from "jszip";
import PDFDocument from "pdfkit";
import { describe, expect, it, onTestFinished } from "vitest";
import { BlobStore } from "../../blob-store/blob-store.ts";
import { ChatFileStore } from "../../files/chat-file-store.ts";
import { MAX_IMAGE_BYTES } from "../tools/images.ts";
import { makeChatFileReader } from "./read-chat-file-content.ts";
import { MAX_READ_CHARACTERS } from "./read-lines.ts";

const FILE = "0199a3a0-0000-7000-8000-0000000000f1";

/** The first bytes of every PNG file. */
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function storedFile({
	content,
	id = FILE,
	name = "notes.txt",
	contentType = "text/plain; charset=utf-8",
}: {
	content: string | Uint8Array;
	id?: string;
	name?: string;
	contentType?: string;
}): ChatFileStore.StoredFile {
	const bytes = typeof content === "string" ? new TextEncoder().encode(content) : content;
	return { id, name, contentType, size: bytes.byteLength, stream: Stream.succeed(bytes) };
}

function readerForTest() {
	const scope = Scope.makeUnsafe();
	onTestFinished(() => Effect.runPromise(Scope.close(scope, Exit.void)));
	return Effect.runSync(Scope.provide(scope)(makeChatFileReader));
}

const lineRequest = Schema.decodeSync(chatFileLinesSchema);

function readFrom(
	file: ChatFileStore.StoredFile,
	input: typeof chatFileLinesSchema.Encoded = {},
	acceptsImages = false,
) {
	const readFile = readerForTest();
	return Effect.runPromise(
		readFile(Effect.succeed(file), lineRequest(input), Effect.succeed(acceptsImages)),
	);
}

const read = (content: string, input: typeof chatFileLinesSchema.Encoded) =>
	readFrom(storedFile({ content }), input);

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

const wordNamespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

async function wordFile(body: string, zip = new JSZip()) {
	zip.file(
		"word/document.xml",
		`<w:document xmlns:w="${wordNamespace}"><w:body>${body}</w:body></w:document>`,
	);
	return storedFile({
		name: "invoice.docx",
		contentType: "application/octet-stream",
		content: await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" }),
	});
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
		const source = storedFile({
			content: "const a = 1;\n",
			name: "main.ts",
			contentType: "video/mp2t",
		});
		expect(await readFrom(source, {})).toEqual({ lines: "1\tconst a = 1;", totalLines: 1 });
		// A CSV saved by Excel in Windows-1252: "café", with é as the byte E9.
		const csv = storedFile({
			content: new Uint8Array([0x63, 0x61, 0x66, 0xe9]),
			name: "menu.csv",
			contentType: "text/csv",
		});
		expect(await readFrom(csv, {})).toEqual({ lines: "1\tcaf�", totalLines: 1 });
	});

	it("keeps text about the PDF format readable even without a text media type", async () => {
		const notes = storedFile({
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
		const readFile = readerForTest();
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
			Effect.runPromise(readFile(open, lineRequest({ limit: 1 }), textOnly)),
			Effect.runPromise(readFile(open, lineRequest({ pattern: "total" }), textOnly)),
		]);
		expect(first).toEqual({ lines: "1\tInvoice 42", totalLines: 2, continueFrom: 2 });
		expect(match).toEqual({ lines: "2\tTotal due $125", totalLines: 2 });
		for (let i = 0; i < 4; i++) {
			const note = storedFile({ id: `notes-${i}`, content: "Plain text" });
			await Effect.runPromise(readFile(Effect.succeed(note), {}, textOnly));
		}
		expect(await Effect.runPromise(readFile(open, lineRequest({ offset: 2 }), textOnly))).toEqual(
			match,
		);
		expect(bytesRead).toBe(bytes.length);
		const removed = new ChatFileStore.FileNotFound({ fileId: FILE });
		expect(await Effect.runPromise(Effect.flip(readFile(removed, {}, textOnly)))).toEqual(removed);
	});

	it("keeps a warning about unreadable pages separate from search matches", async () => {
		const mixed = storedFile({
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
		word.file(
			"word/footnotes.xml",
			`<w:footnotes xmlns:w="${wordNamespace}"><w:footnote w:id="1"><w:p><w:r><w:t>Excludes tax</w:t></w:r></w:p></w:footnote></w:footnotes>`,
		);
		word.file(
			"word/header1.xml",
			`<w:hdr xmlns:w="${wordNamespace}"><w:p><w:r><w:t>Draft</w:t></w:r></w:p></w:hdr>`,
		);
		const invoice = await wordFile(
			`<w:p><w:r><w:t>Invoice 42</w:t><w:br/><w:t>Seattle</w:t><w:footnoteReference w:id="1"/></w:r></w:p>
			<w:tbl><w:tr>
				<w:tc><w:p><w:r><w:t>Total due</w:t></w:r></w:p></w:tc>
				<w:tc><w:p><w:r><w:t>$125</w:t></w:r></w:p></w:tc>
			</w:tr></w:tbl>`,
			word,
		);
		expect(await readFrom(invoice, {})).toMatchObject({
			lines: expect.stringMatching(
				/Invoice 42\n\d+\tSeattle.*\n[\s\S]*Total due.*\$125[\s\S]*Excludes tax/,
			),
			warning: expect.stringMatching(/header/i),
		});
	});

	it("reads filled PDF values beside their labels, including a page with only form fields", async () => {
		const invoice = storedFile({
			name: "invoice.pdf",
			contentType: "application/pdf",
			content: await pdf((document) => {
				document
					.font("Helvetica")
					.initForm()
					.text("Invoice 1001")
					.formText("Amount due", 200, 120, 120, 24, { value: "$257.50" })
					.formText("Internal", 200, 150, 120, 24, { value: "hidden", hidden: true })
					.formText("Passcode", 200, 180, 120, 24, { value: "secret", password: true })
					.addPage()
					.formText("Terms", 200, 120, 120, 24, { value: "Net 30" });
			}),
		});
		const result = await readFrom(invoice);
		expect(result).toEqual({
			lines: "1\tInvoice 1001\n2\tAmount due: $257.50\n3\tTerms: Net 30",
			totalLines: 3,
		});
	});

	it("omits hidden Word text, separates pages and columns and keeps displayed field values", async () => {
		const zip = new JSZip();
		zip.file(
			"word/styles.xml",
			`<w:styles xmlns:w="${wordNamespace}">
			<w:style w:type="character" w:styleId="Internal"><w:name w:val="Internal"/><w:rPr><w:vanish/></w:rPr></w:style>
			<w:style w:type="character" w:styleId="Inherited"><w:basedOn w:val="Internal"/></w:style>
		</w:styles>`,
		);
		const terms = await wordFile(
			`<w:p>
			<w:r><w:t xml:space="preserve">Due in </w:t></w:r>
			<w:r><w:rPr><w:vanish/></w:rPr><w:t>1</w:t></w:r>
			<w:r><w:rPr><w:rStyle w:val="Inherited"/></w:rPr><w:t>2</w:t></w:r>
			<w:r><w:rPr><w:vanish w:val="false"/></w:rPr><w:t>30 days</w:t><w:br w:type="page"/><w:t>Order #42</w:t><w:br w:type="column"/><w:t xml:space="preserve">Total </w:t></w:r>
			<w:fldSimple w:instr=" =SUM(ABOVE) "><w:r><w:t>$125</w:t></w:r></w:fldSimple>
		</w:p>`,
			zip,
		);
		expect(await readFrom(terms)).toMatchObject({
			lines: "1\tDue in 30 days\n2\tOrder #42\n3\tTotal $125",
		});
	});

	it("warns when unsupported Word content is omitted, even if the search has no matches", async () => {
		const equation = await wordFile(`<w:p><w:r><w:t>Gross total</w:t></w:r>
			<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><m:r><m:t>125</m:t></m:r></m:oMath></w:p>`);
		expect(await readFrom(equation, { pattern: "absent" })).toMatchObject({
			lines: "",
			warning: expect.stringMatching(/omitted|unsupported/i),
		});
	});

	it("can page through a long Word paragraph without losing text at a surrogate pair", async () => {
		const text = `${"x".repeat(1999)}😀${"y".repeat(650)} Free returns until January.`;
		const file = await wordFile(`<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`);
		const first = await readFrom(file, { limit: 1 });
		if (!("lines" in first) || !first.continueFrom) throw new Error("Expected a second passage");
		const second = await readFrom(file, { offset: first.continueFrom });
		if (!("lines" in second)) throw new Error("Expected the end of the paragraph");
		expect(first.lines.isWellFormed()).toBe(true);
		expect(first.lines.slice(2) + second.lines.slice(2)).toBe(text);
	});

	it("suggests a fresh copy for a broken Word document", async () => {
		const broken = storedFile({
			contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
			content: "broken",
		});
		expect(await readFrom(broken, {})).toEqual({ refused: expect.stringMatching(/fresh copy/i) });
	});

	it("reads three attachments requested together", async () => {
		const readFile = readerForTest();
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
					const note = Buffer.from("Short note");
					const file = storedFile({ id: contentType, contentType, content: note });
					const stream = Stream.fromEffect(Effect.delay(Effect.succeed(note), "16 seconds"));
					return readFile(Effect.succeed({ ...file, stream }), {}, Effect.succeed(false));
				};
				const requests = Effect.all([slowFile("application/pdf"), slowFile("text/plain")], {
					concurrency: "unbounded",
				});
				const pending = yield* Effect.forkChild(requests.pipe(Effect.timeout("20 seconds")));
				yield* TestClock.adjust("21 seconds");
				return yield* Fiber.join(pending);
			}).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
		);
		expect(results).toEqual([
			{ refused: expect.stringMatching(/try again/i) },
			{ lines: "1\tShort note", totalLines: 1 },
		]);
	});

	it("shares one deadline for concurrent reads of a mislabeled PDF and retries later", async () => {
		let downloads = 0;
		const results = await Effect.runPromise(
			Effect.gen(function* () {
				const readFile = yield* makeChatFileReader;
				const file = storedFile({
					name: "invoice.bin",
					contentType: "application/octet-stream",
					content: "%PDF-1.7\n1234",
				});
				const stalled = Effect.succeed({
					...file,
					stream: Stream.concat(
						file.stream.pipe(
							Stream.tap(() =>
								Effect.sync(() => {
									downloads++;
								}),
							),
						),
						Stream.never,
					),
				});
				const read = readFile(stalled, {}, Effect.succeed(false));
				const requests = Effect.all([read, read, read], { concurrency: "unbounded" });
				const pending = yield* Effect.forkChild(requests.pipe(Effect.timeout("20 seconds")));
				yield* TestClock.adjust("21 seconds");
				const shared = yield* Fiber.join(pending);
				const retry = yield* Effect.forkChild(read);
				yield* TestClock.adjust("16 seconds");
				return [...shared, yield* Fiber.join(retry)];
			}).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
		);
		expect(downloads).toBe(2);
		for (const result of results)
			expect(result).toMatchObject({ refused: expect.stringMatching(/too long/i) });
	});

	it("keeps cached reads available while several callers wait on one slow PDF", async () => {
		const ready = storedFile({
			name: "ready.pdf",
			contentType: "application/pdf",
			content: await pdf((document) => document.text("Ready")),
		});
		const stalled = { ...ready, id: "stalled", stream: Stream.never };
		const reader = readerForTest();
		const request = (file: ChatFileStore.StoredFile) =>
			reader(Effect.succeed(file), {}, Effect.succeed(false));
		const first = await Effect.runPromise(request(ready));
		const again = await Effect.runPromise(
			Effect.gen(function* () {
				yield* Effect.forkChild(
					Effect.all(
						Array.from({ length: 4 }, () => request(stalled)),
						{ concurrency: "unbounded" },
					),
				);
				yield* TestClock.adjust(1);
				const cached = yield* Effect.forkChild(request(ready).pipe(Effect.timeout("1 second")));
				yield* TestClock.adjust("2 seconds");
				return yield* Fiber.join(cached);
			}).pipe(Effect.provide(TestClock.layer())),
		);
		expect(again).toEqual(first);
	});

	it("suggests a searchable copy for a PDF with no selectable text", async () => {
		const drawing = storedFile({
			name: "drawing.pdf",
			contentType: "application/octet-stream",
			content: await pdf((document) => document.rect(10, 10, 50, 50).fill()),
		});

		expect(await readFrom(drawing, {})).toEqual({ refused: expect.stringMatching(/searchable/i) });
	});

	it("asks for an unlocked copy when the PDF needs a password", async () => {
		const locked = storedFile({
			name: "locked.pdf",
			contentType: "application/pdf",
			content: await pdf((document) => document.text("Private"), { userPassword: "test" }),
		});

		expect(await readFrom(locked, {})).toEqual({ refused: expect.stringMatching(/unlocked/i) });
	});

	it("explains how to replace an unreadable PDF without returning its source", async () => {
		const broken = storedFile({
			name: "broken.pdf",
			contentType: "application/pdf",
			content: "%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>",
		});

		expect(await readFrom(broken, {})).toEqual({ refused: expect.stringMatching(/fresh copy/i) });
	});

	it("refuses an unsupported binary file", async () => {
		const zip = storedFile({
			content: new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00]),
			name: "archive.zip",
			contentType: "application/zip",
		});
		const notUtf8 = storedFile({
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
			readFrom(storedFile({ content, name: "chart.png", contentType }), {}, true);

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

		const reader = readerForTest();
		const image = Effect.succeed(
			storedFile({ content: new Uint8Array(PNG), contentType: "image/png" }),
		);
		const [shown, hidden] = await Effect.runPromise(
			Effect.all(
				[reader(image, {}, Effect.succeed(true)), reader(image, {}, Effect.succeed(false))],
				{ concurrency: "unbounded" },
			),
		);
		expect(shown).toHaveProperty("images");
		expect(hidden).toEqual({ refused: "The file is an image, and you can't be shown images." });
		expect(
			await readFrom(storedFile({ content: large, contentType: "image/png" }), {}, true),
		).toEqual({
			refused: `The image is ${MAX_IMAGE_BYTES + 1} bytes, larger than the ${MAX_IMAGE_BYTES} that can be shown.`,
		});
	});

	it.each([
		[
			new BlobStore.Unavailable({ operation: "get", provider: "postgres", cause: "offline" }),
			"The file can't be read right now. Try again shortly.",
		],
		[
			new BlobStore.Rejected({ operation: "get", provider: "postgres", cause: "denied" }),
			"Files can't be read in this server.",
		],
	] as const)("explains a %s failure from the blob store", async (error, refused) => {
		const readFile = readerForTest();
		expect(await Effect.runPromise(readFile(error, {}, Effect.succeed(false)))).toEqual({
			refused,
		});
	});
});
