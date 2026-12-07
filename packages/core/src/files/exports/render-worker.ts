import type { SlidePictureExportFailed, WordExportFailed } from "@sugabots/contracts/errors/files";
import type { FileImageIds } from "@sugabots/contracts/http";
import { liveDocumentSchema } from "@sugabots/contracts/live-document-text";
import { Effect } from "effect";
import { move } from "piscina";
import { Ids } from "../../ids/ids.ts";
import { appFonts } from "./pdf-fonts.ts";
import type { ExportInput, ExportPictureFailure } from "./render-input.ts";

const fonts = appFonts();

export default async function renderExport(input: ExportInput) {
	const document = liveDocumentSchema(input.kind).nodeFromJSON(input.document);
	const imageOf = ({ imageId }: FileImageIds) => Effect.succeed(input.images.get(imageId));
	let render: Effect.Effect<Uint8Array, SlidePictureExportFailed | WordExportFailed>;
	switch (input.format) {
		case "docx": {
			const { wordFileOf } = await import("./word.ts");
			render = wordFileOf(input.file, document, imageOf).pipe(Effect.provide(Ids.layer));
			break;
		}
		case "pptx": {
			const { powerPointFileOf } = await import("./powerpoint.ts");
			render = powerPointFileOf(fonts, input.file, document, imageOf);
			break;
		}
		case "pdf": {
			const { pdfFileOf } = await import("./pdf.ts");
			render = pdfFileOf(fonts, input.file, document, imageOf);
			break;
		}
	}
	// A small converter result can be a view into a Node buffer pool. Transfer only this file.
	return Effect.runPromise(
		render.pipe(
			Effect.map((bytes) => move(Uint8Array.from(bytes))),
			Effect.catchTag("SlidePictureExportFailed", ({ _tag, slideNumber, description }) =>
				Effect.succeed({ _tag, slideNumber, description } satisfies ExportPictureFailure),
			),
		),
	);
}
