import { createRequire } from "node:module";
import type JSZip from "jszip";
import type { DOMParser } from "linkedom/worker";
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
	const { extractText, getDocumentProxy } = await import("unpdf");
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
	const { text } = await extractText(pdf);
	const pages = text.map((page, index) =>
		[page, ...(answers?.get(index + 1) ?? [])].join("\n").trim(),
	);
	const unread = pages.flatMap((page, index) => (page ? [] : [index + 1]));
	const warnings = [
		...(answers ? [] : ["Couldn't read this PDF's form fields."]),
		...(unread.length
			? [
					`Couldn't read text on these pages: ${unread.join(", ")}. Ask for a searchable copy if needed.`,
				]
			: []),
	];
	return {
		text: pages.filter(Boolean).join("\n"),
		...(warnings.length && { warning: warnings.join(" ") }),
	};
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
	const shown = xml.replace(/<\/?w:fldSimple\b[^>]*>/g, "");
	if (!hiddenStyles.size && !shown.includes("vanish")) return shown;
	const document = parser.parseFromString(shown, "text/xml");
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
	return document.toString();
}

async function wordText(bytes: Uint8Array): Promise<DocumentText> {
	// The self-contained browser builds need no access to other packages.
	const require = createRequire(import.meta.url);
	const zipReader: typeof JSZip = require("jszip/dist/jszip.min.js");
	const mammoth: typeof import("mammoth") = require("mammoth/mammoth.browser.js");
	const { DOMParser, parseHTML } = await import("linkedom/worker");
	const zip = await zipReader.loadAsync(bytes);
	// Images and other media are never read, so never decompress them.
	for (const { name } of zip.filter((name, part) => !part.dir && !/\.(xml|rels)$/i.test(name))) {
		zip.remove(name);
	}
	// Count what actually decompresses: a ZIP's own sizes can be wrong.
	let size = 0;
	for (const part of zip.file(/./)) {
		for await (const chunk of part.nodeStream()) {
			size += chunk.length;
			if (size > MAX_WORD_XML_BYTES) {
				return { refused: "This Word document is too large to read. Upload a smaller section." };
			}
		}
	}
	const parser = new DOMParser();
	const styles = await zip.file("word/styles.xml")?.async("string");
	const hiddenStyles = hiddenWordStyles(styles ?? "", parser);
	for (const part of zip.file(/^word\/(document|footnotes|endnotes)\.xml$/)) {
		const xml = await part.async("string");
		zip.file(part.name, visibleWordContent(xml, parser, hiddenStyles));
	}
	const { value, messages } = await mammoth.convertToHtml(
		{ arrayBuffer: await zip.generateAsync({ type: "arraybuffer" }) },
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

// A Word paragraph can be longer than the most of a line a read shows, so give each
// passage a line. Matching whole code points keeps an emoji, two characters long, together.
function withoutLongLines(text: string) {
	return text
		.split("\n")
		.flatMap((line) =>
			line.length > 2_000 ? (line.match(/.{1,999}(?: |$)|.{1,999}/gsu) ?? []) : [line],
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
