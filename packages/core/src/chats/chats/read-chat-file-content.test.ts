import { buffer } from "node:stream/consumers";
import { Effect, Fiber, Stream } from "effect";
import { TestClock } from "effect/testing";
import JSZip from "jszip";
import PDFDocument from "pdfkit";
import { describe, expect, it } from "vitest";
import { BlobStore } from "../../blob-store/blob-store.ts";
import { ChatFileStore } from "../../files/chat-file-store.ts";
import { extractDocumentText } from "../../files/exports/extract-document-text.ts";
import { MAX_IMAGE_BYTES } from "../tools/images.ts";
import { makeDocumentReader } from "./document-text.ts";
import { MAX_READ_CHARACTERS, readChatFileContent } from "./read-chat-file-content.ts";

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
	return Effect.runPromise(
		Effect.scoped(
			Effect.flatMap(makeDocumentReader(extractDocumentText), (readDocument) =>
				readChatFileContent(
					readDocument,
					files.read({ chatId: CHAT, fileId: file }),
					input,
					Effect.succeed(acceptsImages),
				),
			),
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
	{
		contentType = "application/pdf",
		...options
	}: PDFKit.PDFDocumentOptions & { contentType?: string } = {},
) {
	const document = new PDFDocument(options);
	draw(document);
	document.end();
	return holding({ name: "invoice.pdf", contentType, content: await buffer(document) });
}

const wordNamespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

async function wordFile(body: string, zip = new JSZip()) {
	zip.file(
		"word/document.xml",
		`<w:document xmlns:w="${wordNamespace}"><w:body>${body}</w:body></w:document>`,
	);
	return holding({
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

	it("returns CSV rows without embedded NULs", async () => {
		const csv = holding({
			content: Buffer.from("Order,42\r\nTotal,125", "utf16le"),
			name: "invoice.csv",
			contentType: "text/csv",
		});
		expect(await readFrom(csv, {})).toEqual({ lines: "1\tOrder,42\n2\tTotal,125", totalLines: 2 });
	});

	it("reads and searches a PDF's text, whatever type it was given", async () => {
		const invoice = await pdf(
			(document) => document.text("Invoice 42").addPage().text("Total due $125"),
			{ contentType: "application/octet-stream" },
		);
		expect(await readFrom(invoice, { limit: 1 })).toEqual({
			lines: "1\tInvoice 42",
			totalLines: 2,
			continueFrom: 2,
		});
		expect(await readFrom(invoice, { pattern: "total" })).toEqual({
			lines: "2\tTotal due $125",
			totalLines: 2,
		});
	});

	it("reads a PDF form's visible answers", async () => {
		const form = await pdf((document) =>
			document
				.font("Helvetica")
				.initForm()
				.text("Invoice 1001")
				.formText("Amount due", 200, 120, 120, 24, { value: "$257.50" })
				.formText("Internal", 200, 150, 120, 24, { value: "hidden", hidden: true })
				.formText("Passcode", 200, 180, 120, 24, { value: "secret", password: true }),
		);
		expect(await readFrom(form, {})).toEqual({
			lines: "1\tInvoice 1001\n2\tAmount due: $257.50",
			totalLines: 2,
		});
	});

	it("warns about a PDF's pages without text, even when no line matches", async () => {
		const mixed = await pdf((document) =>
			document.text("Cover").addPage().rect(10, 10, 50, 50).fill(),
		);
		expect(await readFrom(mixed, { pattern: "absent" })).toMatchObject({
			lines: "",
			warning: expect.stringMatching(/pages: 2/),
		});
	});

	it("says what to upload instead of a PDF it can't read", async () => {
		const scan = await pdf((document) => document.rect(10, 10, 50, 50).fill());
		const locked = await pdf((document) => document.text("Private"), { userPassword: "test" });
		const broken = holding({ contentType: "application/pdf", content: "%PDF-1.7\n1 0 obj\n<<" });
		expect(await readFrom(scan, {})).toEqual({ refused: expect.stringMatching(/searchable/) });
		expect(await readFrom(locked, {})).toEqual({ refused: expect.stringMatching(/unlocked/) });
		expect(await readFrom(broken, {})).toEqual({ refused: expect.stringMatching(/fresh copy/) });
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

	it("warns when unsupported Word content is omitted, even if the search has no matches", async () => {
		const equation = await wordFile(`<w:p><w:r><w:t>Gross total</w:t></w:r>
			<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><m:r><m:t>125</m:t></m:r></m:oMath></w:p>`);
		expect(await readFrom(equation, { pattern: "absent" })).toMatchObject({
			lines: "",
			warning: expect.stringMatching(/unsupported/i),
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
		expect(await readFrom(terms, {})).toMatchObject({
			lines: "1\tDue in 30 days\n2\tOrder #42\n3\tTotal $125",
		});
	});

	it("splits a long Word paragraph without breaking an emoji", async () => {
		for (const before of [998, 999, 1_899, 1_999]) {
			const text = `${"x".repeat(before)}😀${"y".repeat(1_500)}`;
			const file = await wordFile(`<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`);
			const result = await readFrom(file, {});
			if (!("lines" in result)) throw new Error("refused");
			expect(result.lines.isWellFormed()).toBe(true);
			expect(result.lines.replace(/^\d+\t/gm, "").replaceAll("\n", "")).toBe(text);
		}
	});

	it("reads a PDF uploaded as text, whose first bytes arrive in pieces", async () => {
		const invoice = await pdf((document) => document.text("Invoice 42"), {
			contentType: "text/plain",
		});
		const inPieces: Pick<ChatFileStore.Interface, "read"> = {
			read: (ids) =>
				Effect.map(invoice.read(ids), (file) => ({
					...file,
					stream: Stream.flatMap(file.stream, (bytes) =>
						Stream.make(bytes.subarray(0, 3), bytes.subarray(3)),
					),
				})),
		};
		expect(await readFrom(inPieces, {})).toEqual({ lines: "1\tInvoice 42", totalLines: 1 });
	});

	it("parses a document once for simultaneous reads, each with its own lines", async () => {
		const invoice = await pdf((document) => document.text("Invoice 42").text("Total $125"));
		let wholeReads = 0;
		const counted = Effect.map(invoice.read({ chatId: CHAT, fileId: FILE }), (file) => ({
			...file,
			stream: Stream.concat(
				file.stream,
				Stream.drain(Stream.fromEffect(Effect.sync(() => wholeReads++))),
			),
		}));
		const results = await Effect.runPromise(
			Effect.scoped(
				Effect.gen(function* () {
					const readDocument = yield* makeDocumentReader(extractDocumentText);
					const read = (pattern: string) =>
						readChatFileContent(readDocument, counted, { pattern }, Effect.succeed(false));
					return yield* Effect.all([read("invoice"), read("total")], { concurrency: 2 });
				}),
			),
		);
		expect(results).toEqual([
			{ lines: "1\tInvoice 42", totalLines: 2 },
			{ lines: "2\tTotal $125", totalLines: 2 },
		]);
		expect(wholeReads).toBe(1);
	});

	it("gives up on a document that stalls, from its first bytes, but waits for slow text", async () => {
		const slow = (contentType: string, stream: Stream.Stream<Uint8Array>) =>
			Effect.succeed({ id: contentType, name: "a", contentType, size: 4, stream });
		const note = Buffer.from("Note");
		const results = await Effect.runPromise(
			Effect.gen(function* () {
				const readDocument = yield* makeDocumentReader(extractDocumentText);
				const read = (open: ReturnType<typeof slow>) =>
					readChatFileContent(readDocument, open, {}, Effect.succeed(false));
				const late = Stream.fromEffect(Effect.delay(Effect.succeed(note), "8 seconds"));
				const reads = yield* Effect.forkChild(
					Effect.all(
						[
							read(slow("application/pdf", Stream.never)),
							// Eight seconds for its first bytes, then eight more to read it whole.
							read(slow("application/pdf; late", late)),
							read(slow("text/plain", late)),
						],
						{ concurrency: "unbounded" },
					),
				);
				yield* TestClock.adjust("8 seconds");
				yield* TestClock.adjust("7 seconds");
				yield* TestClock.adjust("1 second");
				return yield* Fiber.join(reads);
			}).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
		);
		expect(results).toEqual([
			{ refused: expect.stringMatching(/too long/) },
			{ refused: expect.stringMatching(/too long/) },
			{ lines: "1\tNote", totalLines: 1 },
		]);
	});

	it("reads a Word document without decompressing its images", async () => {
		const zip = new JSZip();
		zip.file("word/media/image1.png", new Uint8Array(100 * 1024 * 1024));
		const file = await wordFile("<w:p><w:r><w:t>Hi</w:t></w:r></w:p>", zip);
		expect(await readFrom(file, {})).toEqual({ lines: "1\tHi", totalLines: 1 });
	});

	it("refuses a file that is neither text nor an image", async () => {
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
				new BlobStore.Unavailable({ operation: "get", provider: "disk", cause: "offline" }),
		};

		expect(await readFrom(unreachable, {})).toEqual({
			refused: "The file can't be read right now. Try again shortly.",
		});
	});

	it("refuses without suggesting another try when the blob store rejects reading", async () => {
		const rejecting: Pick<ChatFileStore.Interface, "read"> = {
			read: () => new BlobStore.Rejected({ operation: "get", provider: "disk", cause: "denied" }),
		};

		expect(await readFrom(rejecting, {})).toEqual({
			refused: "Files can't be read in this server.",
		});
	});
});
