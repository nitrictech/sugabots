export * as ExportRenderer from "./renderer.ts";

import {
	type FileImageNotFound,
	SlidePictureExportFailed,
	WordExportFailed,
} from "@sugabots/contracts/errors/files";
import { Context, Effect, Layer, Schema, Stream } from "effect";
import type { DocumentFormat, DocumentText } from "../../chats/chats/document-text.ts";
import { processLayer, Tier } from "../../tiers.ts";
import type { ImageBytes, RenderFailure } from "./render.ts";
import type { ExportInput } from "./render-input.ts";

/**
 * Reads uploaded documents and renders the Word, PowerPoint and PDF files members download (see
 * `FileDownloads`). The hosted product renders in a Worker of its own, the
 * export renderer (`render-worker.ts`), so the libraries, fonts and
 * WebAssembly that drawing needs stay out of the app's Worker.
 */
export interface Interface {
	readonly readDocument: Binding["readDocument"];
	/**
	 * The file `input` is rendered as, sent as it is made. Each raster
	 * image's bytes are asked of `imageBytes` as the file reaches it, one at a
	 * time, and the file fails with whatever `FileImageNotFound` that gives.
	 */
	readonly render: (
		input: ExportInput,
		imageBytes: ImageBytes,
	) => Stream.Stream<Uint8Array, RenderFailure | FileImageNotFound>;
}

export class Service extends Context.Service<Service, Interface>()(
	"@sugabots/core/ExportRenderer",
) {
	declare readonly [Tier]: "process";
}

/**
 * Renders through `binding`, the service binding to the export renderer
 * Worker's `ExportRendererEntrypoint`, for the app's Worker.
 */
export const bindingLayer = (binding: Binding) =>
	processLayer(
		Layer.succeed(
			Service,
			Service.of({
				readDocument: (format, bytes) => binding.readDocument(format, bytes),
				render: renderedThrough(binding),
			}),
		),
	);

/** What the export renderer Worker's entrypoint answers over RPC (`render-worker.ts`). */
export interface Binding {
	readDocument(format: DocumentFormat, bytes: Uint8Array): Promise<DocumentText>;
	/**
	 * Renders `input`, asking `imageBytes` for each raster image's bytes,
	 * which rejects when it can't give them. Answers once the file's first
	 * bytes are made, or why it can't be rendered.
	 */
	render(input: ExportInput, imageBytes: (imageId: string) => Promise<Uint8Array>): Promise<Reply>;
}

/** A file's first bytes, and the rest as they are made, or why it can't be rendered, encoded. */
export type Reply =
	| { readonly failure: unknown }
	| { readonly first: Uint8Array | undefined; readonly rest: ReadableStream<Uint8Array> };

const failureJson = Schema.toCodecJson(Schema.Union([SlidePictureExportFailed, WordExportFailed]));

/** `failure` as it crosses from the export renderer to the app's Worker. */
const encodedFailure = (failure: RenderFailure): unknown => Schema.encodeSync(failureJson)(failure);

/**
 * The renderer's side of `bindingLayer`: answers `render` with the file's
 * first bytes once `file` makes them, or its `RenderFailure` before them.
 * Any failure after the first bytes, or any other, ends the stream.
 */
export const replyOf = (
	file: Stream.Stream<Uint8Array, RenderFailure | FileImageNotFound>,
): Effect.Effect<Reply> =>
	Effect.gen(function* () {
		const tagged = file.pipe(
			Stream.map((bytes): Part => ({ bytes })),
			Stream.catchTags({
				SlidePictureExportFailed: (failure) => Stream.succeed<Part>({ failure }),
				WordExportFailed: (failure) => Stream.succeed<Part>({ failure }),
			}),
		);
		const parts = (yield* Stream.toReadableStreamEffect(tagged)).getReader();
		const head = yield* Effect.promise(() => parts.read());
		const first = head.done ? undefined : head.value;
		if (first && "failure" in first) {
			yield* Effect.promise(() => parts.cancel());
			return { failure: encodedFailure(first.failure) };
		}
		const rest = new ReadableStream<Uint8Array>(
			{
				async pull(controller) {
					const next = await parts.read();
					if (next.done) return controller.close();
					if ("failure" in next.value) return controller.error(next.value.failure);
					controller.enqueue(next.value.bytes);
				},
				cancel: (reason) => parts.cancel(reason),
			},
			{ highWaterMark: 0 },
		);
		return { first: first?.bytes, rest };
	});

type Rendered = Stream.Stream<Uint8Array, RenderFailure | FileImageNotFound>;

type Part = { readonly bytes: Uint8Array } | { readonly failure: RenderFailure };

const renderedThrough =
	(binding: Binding): Interface["render"] =>
	(input, imageBytes) =>
		Stream.unwrap(
			Effect.gen(function* () {
				// The renderer only learns that an image's read failed, so which way it failed is kept here.
				let missing: FileImageNotFound | undefined;
				const context = yield* Effect.context<never>();
				const ask = (imageId: string) =>
					Effect.runPromiseWith(context)(
						imageBytes(imageId).pipe(
							Effect.tapError((error) =>
								Effect.sync(() => {
									missing = error;
								}),
							),
						),
					);
				const failed = (error: unknown): Rendered =>
					missing ? Stream.fail(missing) : Stream.die(error);
				const streamOf = (reply: Reply): Rendered => {
					if ("failure" in reply) {
						return Stream.fail(Schema.decodeUnknownSync(failureJson)(reply.failure));
					}
					const rest = Stream.fromReadableStream({
						evaluate: () => reply.rest,
						onError: (error) => error,
					}).pipe(Stream.catch(failed));
					return reply.first ? Stream.concat(Stream.succeed(reply.first), rest) : rest;
				};
				return yield* Effect.promise(() => binding.render(input, ask)).pipe(
					Effect.map(streamOf),
					Effect.catchDefect((error) => Effect.succeed(failed(error))),
				);
			}),
		);
