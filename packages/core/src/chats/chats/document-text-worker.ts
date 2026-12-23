import { Readable } from "node:stream";
import JSZip from "jszip";
import { parseHTML } from "linkedom";
import mammoth from "mammoth";
import { extractText, getDocumentProxy } from "unpdf";
import type { DocumentFormat, DocumentText } from "./document-text.ts";

const MAX_PDF_PAGES = 1_000;
const MAX_WORD_XML_BYTES = 16 * 1024 * 1024;

// Page text omits interactive answers. PDF.js exposes visibility and password flags
// on the original widgets, which unpdf's simplified form fields discard.
function pdfAnswers(fields: Map<string, object[]> | null) {
	const answers = new Map<number, string[]>();
	for (const [name, widgets] of fields ?? []) {
		const field = widgets.find(
			(widget) =>
				"type" in widget &&
				widget.type &&
				widget.type !== "button" &&
				widget.type !== "signature" &&
				!("hidden" in widget && widget.hidden) &&
				!("password" in widget && widget.password),
		);
		if (!field || !("value" in field) || typeof field.value !== "string" || !field.value) continue;
		if (!("page" in field) || typeof field.page !== "number" || field.page < 0) continue;
		const pageNumber = field.page + 1;
		const page = answers.get(pageNumber) ?? [];
		page.push(`${name}: ${field.value}`);
		answers.set(pageNumber, page);
	}
	return answers;
}

async function pdfText(bytes: Uint8Array): Promise<DocumentText> {
	const pdf = await getDocumentProxy(bytes, { verbosity: 0 });
	if (pdf.numPages > MAX_PDF_PAGES) {
		return {
			refused: `This PDF has more than ${MAX_PDF_PAGES} pages. Upload just the pages you need.`,
		};
	}
	const answers = pdfAnswers(await pdf.getFieldObjects());
	const { text } = await extractText(pdf);
	const pages = text.map((page, index) =>
		[page, ...(answers.get(index + 1) ?? [])].join("\n").trim(),
	);
	const unread = pages.flatMap((page, index) => (page ? [] : [index + 1]));
	return {
		text: pages.filter(Boolean).join("\n"),
		...(unread.length && {
			warning: `Couldn't read text on these pages: ${unread.join(", ")}. Ask for a searchable copy if needed.`,
		}),
	};
}

async function wordText(bytes: Uint8Array): Promise<DocumentText> {
	const zip = await JSZip.loadAsync(bytes);
	// Count what actually decompresses: a ZIP's own sizes can be wrong.
	let size = 0;
	for (const part of zip.file(/\.(xml|rels)$/i)) {
		for await (const chunk of new Readable().wrap(part.nodeStream())) {
			size += chunk.length;
			if (size > MAX_WORD_XML_BYTES) {
				return { refused: "This Word document is too large to read. Upload a smaller section." };
			}
		}
	}
	// Mammoth drops simple fields, such as a calculated total, so keep only what they show.
	const body = await zip.file("word/document.xml")?.async("string");
	if (body) zip.file("word/document.xml", body.replace(/<\/?w:fldSimple\b[^>]*>/g, ""));
	const { value, messages } = await mammoth.convertToHtml(
		{ buffer: await zip.generateAsync({ type: "nodebuffer" }) },
		{
			styleMap: ["br[type='page'] => br", "br[type='column'] => br"],
			includeEmbeddedStyleMap: false,
			externalFileAccess: false,
			convertImage: mammoth.images.imgElement(async () => ({ src: "" })),
		},
	);
	const { document } = parseHTML(`<html><body>${value}</body></html>`);
	// A search for a row label should also return the amount in its neighboring cell.
	for (const row of document.querySelectorAll("tr")) {
		const paragraph = document.createElement("p");
		paragraph.textContent = [...row.children].map((cell) => cell.innerText).join(" | ");
		row.replaceWith(paragraph);
	}
	const omitted = [
		...(zip.file(/^word\/(header|footer)\d*\.xml$/i).length ? ["headers and footers"] : []),
		...(messages.some(({ message }) => /ignored/i.test(message)) ? ["unsupported content"] : []),
	];
	return {
		text: document.body.innerText.trim(),
		...(omitted.length && {
			warning: `The text leaves out the document's ${omitted.join(" and ")}. Ask for a PDF if it looks incomplete.`,
		}),
	};
}

// A Word paragraph can be longer than the most of a line a read shows, so give each passage a line.
function withoutLongLines(text: string) {
	return text
		.split("\n")
		.flatMap((line) =>
			line.length > 2_000 ? (line.match(/.{1,1900}(?: |$)|.{1,1900}/g) ?? []) : [line],
		)
		.join("\n");
}

async function read(format: DocumentFormat, bytes: Uint8Array): Promise<DocumentText> {
	try {
		const result = await { pdf: pdfText, docx: wordText }[format](bytes);
		if ("refused" in result) return result;
		if (!result.text) {
			return {
				refused:
					"Couldn't find any text in this document. It may be a scan. Ask the member to upload a searchable copy or paste the text.",
			};
		}
		// A PDF font can map a glyph to NUL, which PostgreSQL refuses in a stored tool result.
		const text = withoutLongLines(result.text.replaceAll("\0", "").toWellFormed());
		return { ...result, text };
	} catch (error) {
		return {
			refused:
				error instanceof Error && error.name === "PasswordException"
					? "This PDF needs a password. Ask for an unlocked copy."
					: "Couldn't read this document. Ask the member to upload a fresh copy or paste the text.",
		};
	}
}

process.once(
	"message",
	async ({ format, bytes }: { format: DocumentFormat; bytes: Uint8Array }) => {
		process.send?.(await read(format, bytes));
	},
);
