import type { MessagePort } from "node:worker_threads";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeWorkerRunner from "@effect/platform-node/NodeWorkerRunner";
import type { FileImageIds } from "@sugabots/contracts/http";
import { liveDocumentSchema } from "@sugabots/contracts/live-document-text";
import { Effect, Layer, Queue, Stream } from "effect";
import * as RpcServer from "effect/rpc/RpcServer";
import { Ids } from "../../ids/ids.ts";
import { appFonts } from "./pdf-fonts.ts";
import { type ExportInput, ExportRenders, owned } from "./render-input.ts";

const fonts = appFonts();

const documentOf = (input: ExportInput) =>
	liveDocumentSchema(input.kind).nodeFromJSON(input.document);

const imagesOf =
	(input: ExportInput) =>
	({ imageId }: FileImageIds) =>
		Effect.succeed(input.images.get(imageId));

const renderOffice = Effect.fnUntraced(function* (
	input: ExportInput & { readonly format: "docx" | "pptx" },
) {
	if (input.format === "docx") {
		const { wordFileOf } = yield* Effect.promise(() => import("./word.ts"));
		return yield* wordFileOf(input.file, documentOf(input), imagesOf(input)).pipe(
			Effect.provide(Ids.layer),
		);
	}
	const { powerPointFileOf } = yield* Effect.promise(() => import("./powerpoint.ts"));
	return yield* powerPointFileOf(fonts, input.file, documentOf(input), imagesOf(input));
});

const renderPdf = ({
	input,
	images,
}: {
	readonly input: ExportInput & { readonly format: "pdf" };
	readonly images: MessagePort;
}) =>
	Stream.callback<Uint8Array<ArrayBuffer>, Effect.Error<ReturnType<typeof pdfOf>>>(
		(sent) =>
			pdfOf(input, images, (bytes) => Effect.asVoid(Queue.offer(sent, owned(bytes)))).pipe(
				Effect.andThen(Queue.end(sent)),
				Effect.ensuring(Effect.sync(() => images.close())),
			),
		{ bufferSize: 1 },
	);

const pdfOf = (
	input: ExportInput & { readonly format: "pdf" },
	images: MessagePort,
	write: (bytes: Uint8Array) => Effect.Effect<void>,
) =>
	Effect.flatMap(
		Effect.promise(() => import("./pdf.ts")),
		({ pdfFileOf }) =>
			pdfFileOf(
				fonts,
				input.file,
				documentOf(input),
				imagesOf(input),
				imageBytesAskedOn(images),
				write,
			),
	);

// One ask at a time: the server ends the render instead of answering one it can't read.
function imageBytesAskedOn(port: MessagePort) {
	let answered: ((bytes: Uint8Array) => void) | undefined;
	port.on("message", (bytes: Uint8Array) => answered?.(bytes));
	return (imageId: string) =>
		Effect.callback<Uint8Array>((resume) => {
			answered = (bytes) => resume(Effect.succeed(bytes));
			port.postMessage(imageId);
			return Effect.sync(() => {
				answered = undefined;
			});
		});
}

// A defect fails only the render it came from, not every render the client has asked for.
RpcServer.layer(ExportRenders, { disableFatalDefects: true }).pipe(
	Layer.provide(ExportRenders.toLayer({ RenderOffice: renderOffice, RenderPdf: renderPdf })),
	Layer.provide(RpcServer.layerProtocolWorkerRunner),
	Layer.provide(NodeWorkerRunner.layer),
	Layer.launch,
	NodeRuntime.runMain,
);
