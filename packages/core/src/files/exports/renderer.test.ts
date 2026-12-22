import { FileImageNotFound } from "@sugabots/contracts/errors/files";
import { documentFromMarkdown } from "@sugabots/contracts/live-document-text";
import type { Node } from "@tiptap/pm/model";
import { Effect, Exit, Stream } from "effect";
import { describe, expect, it } from "vitest";
import { testRendererLayer } from "./drawing.test-support.ts";
import type { KeptBytes } from "./exports.test-support.ts";
import { extractDocumentText } from "./extract-document-text.ts";
import { type ExportInput, exportImageIn } from "./render-input.ts";
import { ExportRenderer } from "./renderer.ts";
import { ownImagesIn } from "./slide-design.ts";
import {
	bulletsSlide,
	deckOf,
	FILE,
	imageHtml,
	keptImage,
	keptImages,
	svgImage,
} from "./slides.test-support.ts";

/**
 * The export renderer Worker's side of the binding, as `render-worker.ts`
 * answers it, rendering in this isolate. Over RPC, the app's `imageBytes`
 * rejects with no more than that it failed.
 */
const renderWorker: ExportRenderer.Binding = {
	readDocument: extractDocumentText,
	render: (input, imageBytes) =>
		Effect.runPromise(
			Effect.flatMap(ExportRenderer.Service, (renderer) =>
				ExportRenderer.replyOf(
					renderer.render(input, (imageId) =>
						Effect.tryPromise({
							try: () => imageBytes(imageId),
							catch: () => new FileImageNotFound({ imageId }),
						}),
					),
				),
			).pipe(Effect.provide(testRendererLayer)),
		),
};

/** What `document` exports as in `format`, with the images of `kept` it shows, and whose bytes `stored` holds. */
function exportOf(
	format: ExportInput["format"],
	document: Node,
	kept: ReadonlyMap<string, KeptBytes>,
	stored: ReadonlyMap<string, KeptBytes> = kept,
) {
	const images = new Map();
	const bytes = new Map<string, Uint8Array>();
	for (const [address, ids] of ownImagesIn(document, { fileId: FILE.id })) {
		const image = kept.get(address);
		const read = image && exportImageIn(Uint8Array.from(image.bytes));
		if (!read) continue;
		images.set(ids.imageId, read);
		const storedImage = stored.get(address);
		if (storedImage) bytes.set(ids.imageId, Uint8Array.from(storedImage.bytes));
	}
	const kind =
		format === "docx" || document.firstChild?.type.name !== "slide" ? "markdown" : "slides";
	const input: ExportInput = {
		format,
		kind,
		file: FILE,
		document: document.toJSON(),
		images,
	};
	return Effect.gen(function* () {
		const renderer = yield* ExportRenderer.Service;
		return yield* renderer
			.render(input, (imageId) => {
				const image = bytes.get(imageId);
				return image ? Effect.succeed(image) : Effect.fail(new FileImageNotFound({ imageId }));
			})
			.pipe(Stream.runCollect, Effect.exit);
	}).pipe(Effect.provide(ExportRenderer.bindingLayer(renderWorker)), Effect.runPromise);
}

const REPORT = documentFromMarkdown(
	["# Report", ...[...keptImages.keys()].map((address) => `![Kept](${address})`)].join("\n\n"),
);

describe("ExportRenderer.bindingLayer", () => {
	it("sends the file the renderer Worker makes, asking for each image's bytes", async () => {
		const exit = await exportOf("docx", REPORT, keptImages);

		expect(Exit.isSuccess(exit)).toBe(true);
		const chunks = Exit.isSuccess(exit) ? exit.value : [];
		expect(Buffer.concat(chunks).subarray(0, 2).toString()).toBe("PK");
	});

	it("fails with the renderer's reason before any bytes, as it is", async () => {
		const broken = keptImage("broken");
		const exit = await exportOf(
			"pdf",
			deckOf(bulletsSlide("Sales", `<p>${imageHtml("Revenue chart", broken)}</p>`)),
			new Map([[broken, svgImage('<svg xmlns="http://www.w3.org/2000/svg"><rect')]]),
		);

		expect(exit).toMatchObject({
			_tag: "Failure",
			cause: {
				reasons: [{ error: { _tag: "SlidePictureExportFailed", slideNumber: 1 } }],
			},
		});
	});

	it("fails with the image that is gone when the file reaches it", async () => {
		const exit = await exportOf("docx", REPORT, keptImages, new Map());

		expect(exit).toMatchObject({
			_tag: "Failure",
			cause: { reasons: [{ error: { _tag: "FileImageNotFound" } }] },
		});
	});
});
