import {
	type FileImageType,
	imageTypeOf,
	MAX_FILE_IMAGE_BYTES,
	type RichTextFileKind,
	rasterImageTypeOf,
} from "@sugabots/contracts";
import type { Editor } from "@tiptap/core";

/*
 * What importing another app's file into a document or deck shares, whatever
 * the file: which of its images the document or deck keeps, and how.
 */

/** An image as the document or deck keeps it: the kind its bytes are, and the bytes. */
export interface KeepableImage {
	type: FileImageType;
	bytes: Uint8Array;
}

/**
 * Keeps an image for the document or deck, answering the address it shows
 * the image from. Fails with the API's failure, or with what kept it from
 * reaching the API.
 */
export type KeepImage = (image: KeepableImage) => Promise<string>;

/**
 * An image in the file couldn't be kept, as when the API couldn't be reached
 * or refused it, so nothing was imported. `cause` is why.
 */
// biome-ignore lint/plugin/errors-implement-domain-error: The import's own signal in the browser, carrying the API's failure as its cause, which the import screen reads.
export class ImageNotKept extends Error {
	constructor(cause: unknown) {
		super("An image in the imported file could not be kept", { cause });
		this.name = "ImageNotKept";
	}
}

/**
 * Reads the format from the bytes. Oversized images and unrecognized formats
 * are left out of the import.
 */
export function keepableImage(
	bytes: Uint8Array,
	kind: RichTextFileKind,
): KeepableImage | undefined {
	if (bytes.byteLength > MAX_FILE_IMAGE_BYTES) return undefined;
	const type = kind === "slides" ? imageTypeOf(bytes) : rasterImageTypeOf(bytes);
	return type && { type, bytes };
}

export function requireEditing(editor: Editor, signal: AbortSignal): void {
	signal.throwIfAborted();
	if (editor.isDestroyed || !editor.isEditable) throw new Error("Editing has stopped");
}
