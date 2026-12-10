import { randomUUID } from "node:crypto";
import { chmod, open, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";

const OWNER_READ_WRITE = 0o600;

/** Replaces a file in one rename, keeping the new contents private until fully written. */
export async function writeFileAtomically(
	path: string,
	content: string,
	mode = OWNER_READ_WRITE,
): Promise<void> {
	// Use a fixed-length name so even a long destination name fits.
	const temporary = join(dirname(path), `.sugabots-${randomUUID()}.tmp`);
	const file = await open(temporary, "wx", OWNER_READ_WRITE);
	try {
		try {
			await file.writeFile(content, "utf8");
			// On disk before the rename, so a power cut can't leave the new name empty.
			await file.sync();
		} finally {
			await file.close();
		}
		await chmod(temporary, mode);
		await rename(temporary, path);
	} catch (error) {
		await rm(temporary, { force: true }).catch(() => {});
		throw error;
	}
}
