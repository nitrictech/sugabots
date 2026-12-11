import { createHash } from "node:crypto";
import type { BlobStore } from "../blob-store/blob-store.ts";
import * as Versions from "../versioned-content/versions.ts";

export const versionKey = (fileId: string, versionId: string) =>
	Versions.versionKey("files", fileId, versionId);

export const versionContent = (blobs: BlobStore.Interface, fileId: string, versionId: string) =>
	Versions.versionContent(blobs, versionKey(fileId, versionId));

export const contentRevision = (content: string) =>
	createHash("sha256").update(content).digest("hex");
