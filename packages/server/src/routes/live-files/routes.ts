import { MAX_FILE_IMAGE_BYTES } from "@sugabots/contracts";
import { FileTooLarge, UploadInterrupted } from "@sugabots/contracts/errors/chats";
import type { OutputOf } from "@sugabots/contracts/operations";
import { Effect, Stream } from "effect";
import { HttpServerResponse } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";
import { operationCaller } from "../../auth/middleware.ts";
import { ServerApi } from "../../http/api.ts";
import { answerAsHttp } from "../../http/errors.ts";
import { fileResponse } from "../../http/file-response.ts";

/**
 * The operations that keep and serve a live file's images and export its
 * current content as an office file or PDF.
 */
export const liveFileRoutes = HttpApiBuilder.group(ServerApi, "liveFiles", (handlers) =>
	Effect.map(operationCaller, (callOperation) => {
		/** A file made to save, offered as an attachment that no browser keeps, as it is made anew each time. */
		const offered = (download: OutputOf<"files.downloadWord">) =>
			fileResponse(download, "madeOnRequest").pipe(
				HttpServerResponse.setHeader("access-control-expose-headers", "content-disposition"),
			);
		return handlers
			.handleRaw("keepImage", ({ params, query, request }) =>
				// Raw, so the image streams to the operation rather than being decoded first.
				Effect.gen(function* () {
					// Refused before any of it is read, when it says how large it is.
					if (Number(request.headers["content-length"]) > MAX_FILE_IMAGE_BYTES) {
						return yield* new FileTooLarge({ maxSize: MAX_FILE_IMAGE_BYTES });
					}
					return yield* callOperation("files.keepImage", {
						fileId: params.fileId,
						type: query.type,
						content: request.stream.pipe(Stream.mapError(() => new UploadInterrupted())),
					});
				}).pipe(answerAsHttp),
			)
			.handle("image", ({ params }) =>
				callOperation("files.image", { fileId: params.fileId, imageId: params.imageId }).pipe(
					// An image's id is the digest of its bytes, so what is at its address never changes.
					Effect.map((image) => fileResponse(image, "unchanging")),
					answerAsHttp,
				),
			)
			.handle("downloadWord", ({ params }) =>
				callOperation("files.downloadWord", { fileId: params.fileId }).pipe(
					Effect.map(offered),
					answerAsHttp,
				),
			)
			.handle("downloadPowerPoint", ({ params }) =>
				callOperation("files.downloadPowerPoint", { fileId: params.fileId }).pipe(
					Effect.map(offered),
					answerAsHttp,
				),
			)
			.handle("downloadPdf", ({ params }) =>
				callOperation("files.downloadPdf", { fileId: params.fileId }).pipe(
					Effect.map(offered),
					answerAsHttp,
				),
			)
			.handle("downloadBoard", ({ params, query }) =>
				callOperation("files.downloadBoard", { fileId: params.fileId, ...query }).pipe(
					Effect.map(offered),
					answerAsHttp,
				),
			);
	}),
);
