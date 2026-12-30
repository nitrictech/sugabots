import {
	attachmentNameSchema,
	mediaTypeSchema,
	type UploadedAttachment,
	uploadedAttachmentSchema,
} from "@sugabots/contracts";
import { userText } from "@sugabots/errors";
import { failureForStatus, failureFromResponse } from "@sugabots/sdk";
import { Effect, Option, Schema } from "effect";
import { client } from "@/api.ts";

const decodeUploadedAttachment = Schema.decodeUnknownSync(uploadedAttachmentSchema);
const decodeAttachmentName = Schema.decodeUnknownOption(attachmentNameSchema);
const decodeMediaType = Schema.decodeUnknownOption(mediaTypeSchema);

/** An upload that never got an answer from the API: the connection dropped, or it was stopped. */
// biome-ignore lint/plugin/errors-implement-domain-error: Browser transport signal from XMLHttpRequest.
export class UploadInterrupted extends Error {
	constructor() {
		super("The upload did not finish");
		this.name = "UploadInterrupted";
	}
}

/**
 * Uploads `file` to the project, ready to save in Files or attach to a message.
 * Reports progress as a fraction from 0 to 1. Sent with XMLHttpRequest, because
 * fetch cannot report an upload's progress. Fails with the API's failure when
 * it refuses the file, or `UploadInterrupted` when there is no answer,
 * including when `signal` aborts it.
 */
export function uploadAttachment({
	projectId,
	file,
	onProgress,
	signal,
}: {
	projectId: string;
	file: File;
	onProgress?: (fraction: number) => void;
	signal: AbortSignal;
}): Promise<UploadedAttachment> {
	return new Promise((resolve, reject) => {
		const url = buildUploadUrl(projectId, file);
		if (url === undefined) {
			reject(
				failureForStatus(
					400,
					userText`This file's name is too long or has characters that can't be uploaded. Rename it and try again`,
				),
			);
			return;
		}
		const request = new XMLHttpRequest();
		request.open("POST", url);
		request.withCredentials = true;
		request.responseType = "json";
		request.upload.addEventListener("progress", (event) => {
			if (event.lengthComputable && event.total > 0) onProgress?.(event.loaded / event.total);
		});
		request.addEventListener("load", () => {
			if (request.status !== 201) {
				reject(failureFromResponse(request.response, request.status));
				return;
			}
			try {
				resolve(decodeUploadedAttachment(request.response));
			} catch (error) {
				reject(error);
			}
		});
		request.addEventListener("error", () => reject(new UploadInterrupted()));
		request.addEventListener("abort", () => reject(new UploadInterrupted()));
		if (signal.aborted) {
			reject(new UploadInterrupted());
			return;
		}
		// A folder can share one signal across thousands of requests.
		const abort = () => request.abort();
		signal.addEventListener("abort", abort, { once: true });
		request.addEventListener("loadend", () => signal.removeEventListener("abort", abort));
		request.send(file);
	});
}

/** Where a file attached to a message in the chat is served, shown in place or downloaded. */
export function chatFileUrl(chatId: string, fileId: string): string {
	return client.urls.chatFiles.file({ params: { chatId, fileId } });
}

/**
 * Removes an upload that will not be sent, so it stops counting toward the
 * files a member can have waiting. Nothing waits on it, and a failure is left
 * alone: the API clears unsent uploads by itself after a day.
 */
export function removeUnsentAttachment(projectId: string, fileId: string): void {
	Effect.runPromise(client.api.chats.removeFile({ params: { projectId, fileId } })).catch(() => {});
}

/**
 * The address to upload `file` to, or nothing when its name breaks the API's
 * rules. Its name and type are read as the API reads them, trimmed, before
 * the URL is built. A media type the API won't take is left out, as is a
 * missing one, so the API works the type out from the name.
 */
function buildUploadUrl(projectId: string, file: File): string | undefined {
	const name = Option.getOrUndefined(decodeAttachmentName(file.name));
	if (name === undefined) return undefined;
	const type = Option.getOrUndefined(decodeMediaType(file.type));
	const query = type === undefined ? { name } : { name, type };
	return client.urls.chatFiles.uploadFile({ params: { projectId }, query });
}
