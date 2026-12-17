import { MAX_ATTACHMENT_BYTES } from "@sugabots/contracts";
import { FileTooLarge, UploadInterrupted } from "@sugabots/contracts/errors/chats";
import { Effect, Stream } from "effect";
import type { HttpServerRequest } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";
import { operationCaller } from "../../auth/middleware.ts";
import { ServerApi } from "../../http/api.ts";
import { answerAsHttp } from "../../http/errors.ts";
import { fileResponse } from "../../http/file-response.ts";

/** Reject known oversized bodies before reading, then stream into the blob store. */
function uploadBody(
	request: HttpServerRequest.HttpServerRequest,
): Effect.Effect<Stream.Stream<Uint8Array, UploadInterrupted>, FileTooLarge> {
	if (Number(request.headers["content-length"]) > MAX_ATTACHMENT_BYTES) {
		return Effect.fail(new FileTooLarge({ maxSize: MAX_ATTACHMENT_BYTES }));
	}
	return Effect.succeed(request.stream.pipe(Stream.mapError(() => new UploadInterrupted())));
}

/**
 * Uploading a chat's file and reading one, each its operation. `ChatFilesApi`
 * says why they are written by hand: the bytes are the body, not JSON.
 */
export const chatFileRoutes = HttpApiBuilder.group(ServerApi, "chatFiles", (handlers) =>
	Effect.map(operationCaller, (callOperation) =>
		handlers
			.handleRaw("uploadFirstAttachment", ({ params, query, request }) =>
				uploadBody(request).pipe(
					Effect.flatMap((content) =>
						callOperation("chats.uploadFirstAttachment", { ...params, ...query, content }),
					),
					answerAsHttp,
				),
			)
			.handleRaw("uploadFile", ({ params, query, request }) =>
				uploadBody(request).pipe(
					Effect.flatMap((content) =>
						callOperation("chats.uploadFile", { ...params, ...query, content }),
					),
					answerAsHttp,
				),
			)
			.handle("file", ({ params }) =>
				callOperation("chats.file", { chatId: params.chatId, fileId: params.fileId }).pipe(
					// A message's files stay as they were sent.
					Effect.map((file) => fileResponse(file, "unchanging")),
					answerAsHttp,
				),
			),
	),
);
