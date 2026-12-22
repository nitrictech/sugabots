import type { OutputOf } from "@sugabots/contracts/operations";
import { extractText, getDocumentProxy, getResolvedPDFJS } from "unpdf";
import type { PdfRead } from "./read-chat-file-content.ts";
import { readLines } from "./read-lines.ts";

const MAX_PAGES = 1_000;
const MAX_TEXT_CHARACTERS = 4_000_000;

/** Only the requested lines leave the worker, even if the PDF expands to many pages of text. */
async function readPdf({ bytes, range }: PdfRead): Promise<OutputOf<"chats.readChatFile">> {
	try {
		const pdf = await getDocumentProxy(bytes, { verbosity: 0 });
		if (pdf.numPages > MAX_PAGES) {
			return {
				refused: `This PDF has more than ${MAX_PAGES} pages. Upload just the pages you need.`,
			};
		}
		const pages: string[] = [];
		let characters = 0;
		for (let number = 1; number <= pdf.numPages; number++) {
			const { text } = await extractText(pdf, { pages: [number], mergePages: true });
			// A font can map a glyph to NUL, which PostgreSQL refuses in a stored tool result.
			const page = text.replaceAll("\0", "").toWellFormed().trim();
			characters += page.length;
			if (characters > MAX_TEXT_CHARACTERS) {
				return { refused: "This PDF has too much text to read. Upload just the pages you need." };
			}
			pages.push(page || `[Couldn't read text on page ${number}]`);
		}
		if (!characters) {
			return {
				refused:
					"Couldn't read any text in this PDF. It may be a scan or use an unsupported font. Ask the member to upload a searchable copy or paste the text.",
			};
		}
		return readLines(pages.join("\n"), range);
	} catch (error) {
		if (error instanceof Error && error.name === "PasswordException") {
			return { refused: "This PDF needs a password. Ask for an unlocked copy." };
		}
		return {
			refused: "Couldn't read this PDF. Ask the member to upload a fresh copy or paste the text.",
		};
	}
}

process.once("message", async (request: PdfRead) => {
	// A missing PDF.js installation is a server error, independent of the file.
	await getResolvedPDFJS();
	process.send?.(await readPdf(request));
});
