/**
 * The export renderer: a Worker of its own that draws the files members
 * download, reached from the app's Worker over a service binding
 * (`ExportRenderer.bindingLayer`). Its bundle holds the fonts as data modules
 * and resvg's WebAssembly (`scripts/exports/build.mjs`).
 */

import { WorkerEntrypoint } from "cloudflare:workers";
import fontFiles from "sugabots:export-fonts";
import resvgWasm from "sugabots:resvg-wasm";
import { FileImageNotFound } from "@sugabots/contracts/errors/files";
import { Effect, ManagedRuntime, Stream } from "effect";
import { extractDocumentText } from "./extract-document-text.ts";
import { inProcessLayer } from "./implementations/in-process.ts";
import type { FontFiles } from "./pdf-fonts.ts";
import type { ExportInput } from "./render-input.ts";
import { ExportRenderer } from "./renderer.ts";

const bundledFontFiles: FontFiles = (file) => {
	const bytes = fontFiles[`${file.package}/${file.name}`];
	if (!bytes) throw new Error(`The renderer is bundled without ${file.package}'s ${file.name}`);
	return new Uint8Array(bytes);
};

// Kept for the isolate's life, so its fonts and resvg are read once.
const runtime = ManagedRuntime.make(inProcessLayer(bundledFontFiles, resvgWasm));

export class ExportRendererEntrypoint extends WorkerEntrypoint implements ExportRenderer.Binding {
	readDocument(...args: Parameters<ExportRenderer.Binding["readDocument"]>) {
		return extractDocumentText(...args);
	}
	render(
		input: ExportInput,
		imageBytes: (imageId: string) => Promise<Uint8Array>,
	): Promise<ExportRenderer.Reply> {
		// The stub would be released when this call answers, before the rest of the file asks for its images.
		const asked = (imageBytes as ImageBytesStub).dup();
		const bytesOf = (imageId: string) =>
			Effect.tryPromise({
				try: () => asked(imageId),
				catch: () => new FileImageNotFound({ imageId }),
			});
		return runtime.runPromise(
			Effect.flatMap(ExportRenderer.Service, (renderer) =>
				ExportRenderer.replyOf(
					renderer
						.render(input, bytesOf)
						.pipe(Stream.ensuring(Effect.sync(() => asked[Symbol.dispose]()))),
				),
			),
		);
	}
}

/** A function the app's Worker passes over RPC, as the renderer holds it. */
type ImageBytesStub = ((imageId: string) => Promise<Uint8Array>) & {
	dup(): ImageBytesStub;
	[Symbol.dispose](): void;
};

export default {
	fetch: () => new Response("Not found", { status: 404 }),
};
