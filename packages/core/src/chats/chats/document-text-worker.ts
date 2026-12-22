import { createRequire } from "node:module";
import type JSZip from "jszip";
import type { DOMParser } from "linkedom/worker";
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
		const answers = await pdf
			.getFieldObjects()
			.then(pdfAnswers)
			.catch(() => undefined);
		const pages: string[] = [];
		const missing: number[] = [];
		let characters = 0;
		for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
			const { text } = await extractText(pdf, { pages: [pageNumber], mergePages: true });
			const page = documentText([text, ...(answers?.get(pageNumber) ?? [])].join("\n"));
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
		const warnings = [];
		if (!answers) warnings.push("Couldn't read this PDF's form fields.");
		if (missing.length) {
			const location = missing.length === 1 ? `page ${missing[0]}` : `pages ${missing.join(", ")}`;
			warnings.push(`Couldn't read text on ${location}. Ask for a searchable copy if needed.`);
		}
		return warnings.length ? { text, warning: warnings.join(" ") } : { text };
	} catch (error) {
		if (error instanceof Error && error.name === "PasswordException") {
			return { refused: "This PDF needs a password. Ask for an unlocked copy." };
		}
		return {
			refused: "Couldn't read this PDF. Ask the member to upload a fresh copy or paste the text.",
		};
	}
}

function wordFlagIsOn(value: string | null) {
	return !["false", "0", "off"].includes(value ?? "true");
}

function hiddenWordStyles(xml: string, parser: DOMParser) {
	const hidden = new Set<string>();
	if (!xml.includes("vanish")) return hidden;
	const styles = parser.parseFromString(xml, "text/xml");
	const children = new Map<string, string[]>();
	for (const style of styles.getElementsByTagName("w:style")) {
		const id = style.getAttribute("w:styleId");
		if (!id) continue;
		const flag = style.querySelector(":scope > w\\:rPr > w\\:vanish");
		const parent = style.querySelector("w\\:basedOn")?.getAttribute("w:val");
		if (flag && wordFlagIsOn(flag.getAttribute("w:val"))) hidden.add(id);
		else if (!flag && parent) {
			const derived = children.get(parent) ?? [];
			derived.push(id);
			children.set(parent, derived);
		}
	}
	// Set iteration visits newly added descendants once, even if styles form a cycle.
	for (const parent of hidden) {
		for (const id of children.get(parent) ?? []) hidden.add(id);
	}
	return hidden;
}

// Mammoth ignores simple fields and includes runs Word hides. Keep the displayed
// result of a field without evaluating instructions from the document.
function visibleWordContent(xml: string, parser: DOMParser, hiddenStyles: ReadonlySet<string>) {
	if (!hiddenStyles.size && !xml.includes("vanish") && !xml.includes("fldSimple")) return xml;
	const document = parser.parseFromString(xml, "text/xml");
	for (const run of document.getElementsByTagName("w:r")) {
		const flag = run.querySelector(":scope > w\\:rPr > w\\:vanish");
		if (flag) {
			if (wordFlagIsOn(flag.getAttribute("w:val"))) run.remove();
			continue;
		}
		if (!hiddenStyles.size) continue;
		const character = run.querySelector(":scope > w\\:rPr > w\\:rStyle");
		const paragraph = run.closest("w\\:p")?.querySelector(":scope > w\\:pPr > w\\:pStyle");
		if (
			[character, paragraph].some((style) => hiddenStyles.has(style?.getAttribute("w:val") ?? ""))
		) {
			run.remove();
		}
	}
	for (const field of document.getElementsByTagName("w:fldSimple")) {
		field.replaceWith(...field.childNodes);
	}
	return document.toString();
}

// Count actual decompressed bytes, even when a ZIP's size metadata is wrong.
// Only XML and relationships go to Mammoth. No image or linked file is opened.
async function boundedWordPackage(zip: JSZip, parser: DOMParser) {
	let size = 0;
	for (const part of Object.values(zip.files)) {
		if (part.dir) continue;
		if (!/\.(xml|rels)$/i.test(part.name)) {
			zip.remove(part.name);
			continue;
		}
		const chunks: Uint8Array[] = [];
		for await (const data of part.nodeStream()) {
			const chunk = typeof data === "string" ? Buffer.from(data) : data;
			size += chunk.byteLength;
			if (size > MAX_WORD_XML_BYTES) return undefined;
			chunks.push(chunk);
		}
		zip.file(part.name, Buffer.concat(chunks));
	}
	const styles = await zip.file("word/styles.xml")?.async("string");
	const hiddenStyles = hiddenWordStyles(styles ?? "", parser);
	for (const part of zip.file(/^word\/(document|footnotes|endnotes)\.xml$/)) {
		const xml = await part.async("string");
		zip.file(part.name, visibleWordContent(xml, parser, hiddenStyles));
	}
	return zip.generateAsync({ type: "arraybuffer", compression: "STORE" });
}

async function wordText({ bytes, maxCharacters }: ExtractionRequest): Promise<Extraction> {
	// The self-contained browser builds need no access to other packages or linked files.
	const require = createRequire(import.meta.url);
	const zipReader: typeof JSZip = require("jszip/dist/jszip.min.js");
	const mammoth: typeof import("mammoth") = require("mammoth/mammoth.browser.js");
	const { DOMParser, parseHTML } = await import("linkedom/worker");
	try {
		const zip = await zipReader.loadAsync(bytes);
		const arrayBuffer = await boundedWordPackage(zip, new DOMParser());
		if (!arrayBuffer)
			return {
				refused: "This Word document expands beyond the reading limit. Upload a smaller section.",
			};
		const { value, messages } = await mammoth.convertToHtml(
			{ arrayBuffer },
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
		const text = documentText(document.body.innerText);
		if (text.length > maxCharacters) return tooMuchText;
		if (!text)
			return {
				refused:
					"Couldn't read text in this Word document. Ask the member to paste the text or upload a copy with selectable text.",
			};
		const warnings = [];
		if (zip.file(/^word\/(header|footer)\d*\.xml$/i).length) {
			warnings.push("Headers and footers aren't included in the Word document text.");
		}
		if (
			messages.some(
				({ type, message }) =>
					type === "error" || /ignored|unsupported|could not find/i.test(message),
			)
		) {
			warnings.push(
				"Some unsupported Word content was omitted. Ask for a PDF if the text looks incomplete.",
			);
		}
		return warnings.length ? { text, warning: warnings.join(" ") } : { text };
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
