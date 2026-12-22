import { Effect, Layer } from "effect";
import { processLayer } from "../../../tiers.ts";
import { drawingOf } from "../drawing.ts";
import { extractDocumentText } from "../extract-document-text.ts";
import type { FontFiles } from "../pdf-fonts.ts";
import { renderedFile } from "../render.ts";
import { ExportRenderer } from "../renderer.ts";
import type { ResvgWasm } from "../svg-images.ts";

/**
 * Renders in the calling isolate, reading fonts from `fontFiles` and drawing
 * SVGs with resvg's WebAssembly `resvgWasm`: what the export renderer Worker
 * runs, and tests. Kept apart from `renderer.ts` so the app's Worker, which
 * renders through `ExportRenderer.bindingLayer`, bundles none of it.
 */
export const inProcessLayer = (fontFiles: FontFiles, resvgWasm: ResvgWasm) =>
	processLayer(
		Layer.effect(
			ExportRenderer.Service,
			Effect.map(drawingOf(fontFiles, resvgWasm), (drawing) =>
				ExportRenderer.Service.of({
					readDocument: extractDocumentText,
					render: (input, imageBytes) => renderedFile(drawing, input, imageBytes),
				}),
			),
		),
	);
