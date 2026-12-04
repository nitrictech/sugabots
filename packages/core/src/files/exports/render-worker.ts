import type { FileImageIds } from "@sugabots/contracts/http";
import { liveDocumentSchema } from "@sugabots/contracts/live-document-text";
import { Effect } from "effect";
import { move } from "piscina";
import { Ids } from "../../ids/ids.ts";
import { appFonts } from "./pdf-fonts.ts";
import type { ExportInput } from "./render-input.ts";

const fonts = appFonts();

export default async function renderExport(input: ExportInput) {
	const document = liveDocumentSchema(input.kind).nodeFromJSON(input.document);
	const imageOf = ({ imageId }: FileImageIds) => Effect.succeed(input.images.get(imageId));
	let bytes: Uint8Array;
	switch (input.format) {
		case "docx": {
			const { wordFileOf } = await import("./word.ts");
			bytes = await Effect.runPromise(
				wordFileOf(input.file, document, imageOf).pipe(Effect.provide(Ids.layer)),
			);
			break;
		}
		case "pptx": {
			const { powerPointFileOf } = await import("./powerpoint.ts");
			bytes = await Effect.runPromise(powerPointFileOf(fonts, input.file, document, imageOf));
			break;
		}
		case "pdf": {
			const { pdfFileOf } = await import("./pdf.ts");
			bytes = await Effect.runPromise(pdfFileOf(fonts, input.file, document, imageOf));
			break;
		}
	}
	// A small converter result can be a view into a Node buffer pool. Transfer only this file.
	return move(Uint8Array.from(bytes));
}
