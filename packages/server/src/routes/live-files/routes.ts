import { MAX_FILE_IMAGE_BYTES } from "@sugabots/contracts";
import { FileTooLarge, UploadInterrupted } from "@sugabots/contracts/errors/chats";
import { Effect, Stream } from "effect";
import { HttpApiBuilder } from "effect/unstable/httpapi";
import { operationCaller } from "../../auth/middleware.ts";
import { ServerApi } from "../../http/api.ts";
import { answerAsHttp } from "../../http/errors.ts";
import { fileResponse } from "../../http/file-response.ts";

/** Keeps and serves the images of a file members edit live. */
export const liveFileRoutes = HttpApiBuilder.group(ServerApi, "liveFiles", (handlers) =>
	Effect.map(operationCaller, (callOperation) =>
		handlers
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
					Effect.map(fileResponse),
					answerAsHttp,
				),
			),
	),
);
