import { uploadedAttachmentSchema } from "@sugabots/contracts";
import { Schema } from "effect";
import { readStoredJson, writeStored } from "@/lib/browser-storage.ts";

// Persist only references. An unfinished upload keeps its name so a refresh
// can explain which file needs to be attached again.
const savedFile = Schema.Struct({
	key: Schema.String.check(Schema.isUUID()),
	name: Schema.String,
	uploaded: Schema.optional(uploadedAttachmentSchema),
});
export type SavedFile = typeof savedFile.Type;
const savedFiles = Schema.Array(savedFile);

export function readDraftFiles(draft: string): readonly SavedFile[] {
	return readStoredJson(`${draft}:files`, savedFiles, []);
}

export function writeDraftFiles(draft: string, files: readonly SavedFile[]) {
	return writeStored(`${draft}:files`, files.length ? JSON.stringify(files) : null);
}
