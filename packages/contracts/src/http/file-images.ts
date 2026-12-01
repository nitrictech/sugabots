import { FILE_IMAGE_PATH } from "../files.ts";
import { API_BASE_PATH } from "./base-path.ts";

/*
 * The address a file members edit live refers to an image it keeps by: a
 * path on the API's own origin, so the document names no installation. An
 * image's id is the SHA-256 of its bytes, in hex, so the same image kept
 * twice is kept once.
 */

declare const checked: unique symbol;

/** The ids an image a file keeps is addressed by, each of the form its address holds. */
export type FileImageIds = {
	readonly fileId: string;
	readonly imageId: string;
	readonly [checked]: true;
};

/** `ids`, when each is of the form an image's address holds; `undefined` otherwise. */
export function fileImageIds(ids: { fileId: string; imageId: string }): FileImageIds | undefined {
	const { fileId, imageId } = ids;
	if (!UUID.test(fileId) || !IMAGE_ID.test(imageId)) return undefined;
	return { fileId, imageId } as FileImageIds;
}

/** Where the image is served, under the API's base path, as a client on another origin asks for it. */
export const fileImagePath = ({ fileId, imageId }: FileImageIds): string =>
	FILE_IMAGE_PATH.replace(":fileId", fileId).replace(":imageId", imageId);

/** The address a document refers to the image by. */
export const fileImageAddress = (ids: FileImageIds): string =>
	`${API_BASE_PATH}${fileImagePath(ids)}`;

/** The image `address` names, when it is the address of an image a file keeps. */
export function fileImageAt(address: string): FileImageIds | undefined {
	const [, fileId, imageId] = ADDRESS.exec(address) ?? [];
	return fileId && imageId ? fileImageIds({ fileId, imageId }) : undefined;
}

/**
 * The image `address` names when it is one `file` keeps: a document shows no
 * other image, another document's included, and holds no other in its Word
 * file.
 */
export function ownImageAt(address: string, file: { fileId: string }): FileImageIds | undefined {
	const ids = fileImageAt(address);
	return ids?.fileId === file.fileId ? ids : undefined;
}

const UUID_FORM = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const IMAGE_ID_FORM = "[0-9a-f]{64}";

const UUID = new RegExp(`^${UUID_FORM}$`);
const IMAGE_ID = new RegExp(`^${IMAGE_ID_FORM}$`);

const ADDRESS = new RegExp(
	`^${API_BASE_PATH}${FILE_IMAGE_PATH.replace(":fileId", `(${UUID_FORM})`).replace(
		":imageId",
		`(${IMAGE_ID_FORM})`,
	)}$`,
);
