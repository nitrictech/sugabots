import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeWorkerRunner from "@effect/platform-node/NodeWorkerRunner";
import type { SlidePictureExportFailed, WordExportFailed } from "@sugabots/contracts/errors/files";
import type { FileImageIds } from "@sugabots/contracts/http";
import { liveDocumentSchema } from "@sugabots/contracts/live-document-text";
import { Effect, Layer } from "effect";
import * as RpcServer from "effect/rpc/RpcServer";
import { Ids } from "../../ids/ids.ts";
import { appFonts } from "./pdf-fonts.ts";
import { type ExportInput, ExportRenders } from "./render-input.ts";

const fonts = appFonts();

const renderExport = Effect.fnUntraced(function* (input: ExportInput) {
	const document = liveDocumentSchema(input.kind).nodeFromJSON(input.document);
	const imageOf = ({ imageId }: FileImageIds) => Effect.succeed(input.images.get(imageId));
	let render: Effect.Effect<Uint8Array, SlidePictureExportFailed | WordExportFailed>;
	switch (input.format) {
		case "docx": {
			const { wordFileOf } = yield* Effect.promise(() => import("./word.ts"));
			render = wordFileOf(input.file, document, imageOf).pipe(Effect.provide(Ids.layer));
			break;
		}
		case "pptx": {
			const { powerPointFileOf } = yield* Effect.promise(() => import("./powerpoint.ts"));
			render = powerPointFileOf(fonts, input.file, document, imageOf);
			break;
		}
		case "pdf": {
			const { pdfFileOf } = yield* Effect.promise(() => import("./pdf.ts"));
			render = pdfFileOf(fonts, input.file, document, imageOf);
			break;
		}
	}
	// A small converter result can be a view into a Node buffer pool. Transfer only this file.
	return Uint8Array.from(yield* render);
});

// A defect fails only the render it came from, not every render the client has asked for.
RpcServer.layer(ExportRenders, { disableFatalDefects: true }).pipe(
	Layer.provide(ExportRenders.toLayer({ RenderExport: renderExport })),
	Layer.provide(RpcServer.layerProtocolWorkerRunner),
	Layer.provide(NodeWorkerRunner.layer),
	Layer.launch,
	NodeRuntime.runMain,
);
