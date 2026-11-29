import { MAX_FILE_IMAGE_BYTES } from "@sugabots/contracts";
import { FileTooLarge, UploadInterrupted } from "@sugabots/contracts/errors/chats";
import type { OutputOf } from "@sugabots/contracts/operations";
import { Effect, Stream } from "effect";
import { HttpApiBuilder } from "effect/unstable/httpapi";
import { operationCaller } from "../../auth/middleware.ts";
import { ServerApi } from "../../http/api.ts";
import { answerAsHttp } from "../../http/errors.ts";
import { fileResponse } from "../../http/file-response.ts";

/**
 * Keeping a live file's image and reading one, and saving a markdown file as
 * Word and a deck as PowerPoint or a PDF, each its operation. `LiveFilesApi`
 * says why they are written by hand: the bytes are the body, not JSON.
 */
export const liveFileRoutes = HttpApiBuilder.group(ServerApi, "liveFiles", (handlers) =>
	Effect.map(operationCaller, (callOperation) => {
		/** A file made to save, offered as an attachment that no browser keeps, as it is made anew each time. */
		const offered = ({ name, contentType, bytes }: OutputOf<"files.downloadWord">) =>
			fileResponse(
				{ name, contentType, size: bytes.byteLength, stream: Stream.succeed(bytes) },
				"madeOnRequest",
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
			);
	}),
);
