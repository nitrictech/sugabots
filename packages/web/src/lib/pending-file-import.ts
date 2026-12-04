/*
 * A Word or PowerPoint file picked on the Files page waits here, by the id of
 * the new file made for it, until that file's editor can import it. A picked
 * file can't travel in the address, and history state would import it again
 * on a reload, so it is held in memory for this tab.
 */
const pendingFileImports = new Map<string, File>();

export function holdFileImport(fileId: string, file: File): void {
	pendingFileImports.set(fileId, file);
}

/** The file held for `fileId` to import, once: taking it lets it go. */
export function takeFileImport(fileId: string): File | undefined {
	const file = pendingFileImports.get(fileId);
	pendingFileImports.delete(fileId);
	return file;
}
