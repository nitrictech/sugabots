import { type EditRequest, LIVE_DOCUMENT_EDIT_REQUESTS } from "@sugabots/contracts/live-document";
import { eq } from "drizzle-orm";
import { applyUpdate, Doc } from "yjs";
import { fileLiveState } from "../../database/schema.ts";
import { onDatabase } from "../../database/testing.ts";

/** The status of a request as a member reopening the file would see it. */
export async function storedEditRequest(fileId: string, messageId: string) {
	const [saved] = await onDatabase((db) =>
		db
			.select({ state: fileLiveState.state })
			.from(fileLiveState)
			.where(eq(fileLiveState.fileId, fileId)),
	);
	if (!saved) return undefined;
	const document = new Doc();
	try {
		applyUpdate(document, saved.state);
		return document.getMap<EditRequest>(LIVE_DOCUMENT_EDIT_REQUESTS).get(messageId);
	} finally {
		document.destroy();
	}
}
