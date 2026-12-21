import { Schema } from "effect";
import { uuidSchema } from "./uuid.ts";

const BYTES_PER_MEGABYTE = 1024 * 1024;

/** The largest file a member can attach to a message, in bytes. */
export const MAX_ATTACHMENT_BYTES = 30 * BYTES_PER_MEGABYTE;

/** `MAX_ATTACHMENT_BYTES` in megabytes, as members are told it. */
export const MAX_ATTACHMENT_MEGABYTES = MAX_ATTACHMENT_BYTES / BYTES_PER_MEGABYTE;

/** The most files one message can carry, also the limit on one member's unsent uploads per project. */
export const MAX_ATTACHMENTS_PER_MESSAGE = 20;

const MAX_ATTACHMENT_NAME_CHARACTERS = 255;

/** A file's name as the member's computer had it, shown beside it and offered when it is downloaded. */
export const attachmentNameSchema = Schema.Trim.check(
	Schema.isMinLength(1),
	Schema.isMaxLength(MAX_ATTACHMENT_NAME_CHARACTERS),
	// Control characters would break the name out of a download's header.
	Schema.isPattern(/^[^\p{Cc}]*$/u),
);

/**
 * A media type such as `image/png` or `text/plain; charset=utf-8`, served
 * back as the file's `Content-Type`, so nothing in it can break out of that
 * header.
 */
export const mediaTypeSchema = Schema.Trim.check(
	Schema.isMaxLength(255),
	Schema.isPattern(/^[\w.+-]+\/[\w.+-]+(\s*;\s*[\w.+-]+=("[^"\r\n]*"|[\w.+-]+))*$/),
);

/** A media type without its parameters, lowercased: `image/png` from `image/PNG; charset=binary`. */
export function mediaTypeEssence(mediaType: string): string {
	return (mediaType.split(";")[0] ?? "").trim().toLowerCase();
}

export const uploadAttachmentQuerySchema = Schema.Struct({
	name: attachmentNameSchema,
	/** The file's media type, when the uploader knows it; otherwise it is taken from the name. */
	type: Schema.optional(mediaTypeSchema),
});

/** Only IDs from the rejected request. Missing, inaccessible and already used files look alike. */
export const missingAttachmentsSchema = Schema.Struct({
	missingFileIds: Schema.Array(Schema.String),
});

/** A member's private upload, ready to attach to a message in its project. */
export const uploadedAttachmentSchema = Schema.Struct({
	id: uuidSchema,
	name: attachmentNameSchema,
	contentType: mediaTypeSchema,
	/** In bytes. */
	size: Schema.Int,
});

export type UploadedAttachment = typeof uploadedAttachmentSchema.Type;
