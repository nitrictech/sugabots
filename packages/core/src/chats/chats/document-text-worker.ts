import { createRequire } from "node:module";
import type JSZip from "jszip";
import type { Extraction, ExtractionRequest } from "./document-text.ts";

const MAX_PDF_PAGES = 1_000;
const MAX_WORD_XML_BYTES = 16 * 1024 * 1024;
const tooMuchText = {
	refused: "This document has too much text to read. Upload just the section you need.",
};

// A PDF font can map a glyph to NUL, which PostgreSQL refuses in a stored tool result.
function documentText(text: string) {
	return text.replaceAll("\0", "").toWellFormed().trim();
}

async function pdfText({ bytes, maxCharacters }: ExtractionRequest): Promise<Extraction> {
	const { extractText, getDocumentProxy, getResolvedPDFJS } = await import("unpdf");
	await getResolvedPDFJS();
	try {
		const pdf = await getDocumentProxy(bytes, { verbosity: 0 });
		if (pdf.numPages > MAX_PDF_PAGES) {
			return {
				refused: `This PDF has more than ${MAX_PDF_PAGES} pages. Upload just the pages you need.`,
			};
		}
		const pages: string[] = [];
		const missing: number[] = [];
		let characters = 0;
		for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
			const { text } = await extractText(pdf, { pages: [pageNumber], mergePages: true });
			const page = documentText(text);
			if (!page) {
				missing.push(pageNumber);
				continue;
			}
			characters += page.length + (pages.length ? 1 : 0);
			if (characters > maxCharacters) return tooMuchText;
			pages.push(page);
		}
		if (!pages.length) {
			return {
				refused:
					"Couldn't read any text in this PDF. It may be a scan or use an unsupported font. Ask the member to upload a searchable copy or paste the text.",
			};
		}
		const text = pages.join("\n");
		if (!missing.length) return { text };
		const location = missing.length === 1 ? `page ${missing[0]}` : `pages ${missing.join(", ")}`;
		return {
			text,
			warning: `Couldn't read text on ${location}. Ask for a searchable copy if needed.`,
		};
	} catch (error) {
		if (error instanceof Error && error.name === "PasswordException") {
			return { refused: "This PDF needs a password. Ask for an unlocked copy." };
		}
		return {
			refused: "Couldn't read this PDF. Ask the member to upload a fresh copy or paste the text.",
		};
	}
}

// Mammoth opens a ZIP in memory. Repack the XML without compression so we
// can count actual inflated bytes before parsing, even with incorrect ZIP sizes.
function boundedWordPackage(zip: JSZip): Promise<ArrayBuffer | undefined> {
	for (const path of Object.keys(zip.files)) {
		if (!/\.(xml|rels)$/i.test(path) && !zip.files[path]?.dir) zip.remove(path);
	}
	const stream = zip.generateInternalStream({
		type: "uint8array",
		compression: "STORE",
		streamFiles: true,
	});
	return new Promise((resolve, reject) => {
		const chunks: Uint8Array[] = [];
		let size = 0;
		stream
			.on("data", (chunk) => {
				size += chunk.byteLength;
				if (size > MAX_WORD_XML_BYTES) {
					stream.pause();
					resolve(undefined);
					return;
				}
				chunks.push(chunk);
			})
			.on("end", () => resolve(new Uint8Array(Buffer.concat(chunks)).buffer))
			.on("error", reject)
			.resume();
	});
}

async function wordText({ bytes, maxCharacters }: ExtractionRequest): Promise<Extraction> {
	// The self-contained browser builds need no access to other packages or linked files.
	const require = createRequire(import.meta.url);
	const zipReader: typeof JSZip = require("jszip/dist/jszip.min.js");
	const mammoth: typeof import("mammoth") = require("mammoth/mammoth.browser.js");
	const { parseHTML } = await import("linkedom/worker");
	try {
		const zip = await zipReader.loadAsync(bytes);
		const arrayBuffer = await boundedWordPackage(zip);
		if (!arrayBuffer)
			return {
				refused: "This Word document expands beyond the reading limit. Upload a smaller section.",
			};
		const { value } = await mammoth.convertToHtml(
			{ arrayBuffer },
			{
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
		const text = documentText(document.body.innerText);
		if (text.length > maxCharacters) return tooMuchText;
		if (!text)
			return {
				refused:
					"Couldn't read text in this Word document. Ask the member to paste the text or upload a copy with selectable text.",
			};
		if (zip.file(/^word\/(header|footer)\d*\.xml$/i).length) {
			return { text, warning: "Headers and footers aren't included in the Word document text." };
		}
		return { text };
	} catch {
		return {
			refused:
				"Couldn't read this Word document. Ask the member to upload a fresh copy or paste the text.",
		};
	}
}

process.once("message", async (request: ExtractionRequest) => {
	const extract = { pdf: pdfText, docx: wordText }[request.format];
	process.send?.(await extract(request));
});
