import { realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, parse, relative, sep } from "node:path";
import { Schema } from "effect";

/**
 * A folder the member trusts the app's own tools with: its real path when
 * they trusted it, and which folder that was, by device and inode, so one
 * moved or replaced since isn't used in its place.
 */
export const TrustedFolder = Schema.Struct({
	path: Schema.String,
	device: Schema.String,
	inode: Schema.String,
});
export type TrustedFolder = typeof TrustedFolder.Type;

/** The trusted folders that are still the folders the member trusted, and those that aren't, by their trusted paths. */
export interface VerifiedFolders {
	readonly roots: readonly string[];
	readonly changed: readonly string[];
}

export type TrustResult =
	| { readonly ok: true; readonly folder: TrustedFolder }
	| { readonly ok: false; readonly message: string };

/**
 * `folder` as the member may trust it, followed through its symlinks: not a
 * network path, not the root of a drive, and not the home directory or one
 * holding it, which would hand over every file the member has.
 */
export async function folderToTrust(folder: string): Promise<TrustResult> {
	if (isRemotePath(folder)) {
		return { ok: false, message: "A folder on another computer can't be trusted." };
	}
	const real = await realpath(folder).catch(() => undefined);
	if (!real) return { ok: false, message: `${folder} doesn't exist.` };
	if (real === parse(real).root) {
		return { ok: false, message: "The whole drive can't be trusted. Pick a folder in it." };
	}
	const home = await realpath(homedir()).catch(() => homedir());
	if (isInside(real, home)) {
		return {
			ok: false,
			message:
				"Your whole home folder, or a folder holding it, can't be trusted. Pick a folder in it.",
		};
	}
	const identity = await stat(real, { bigint: true });
	if (!identity.isDirectory()) return { ok: false, message: `${folder} isn't a folder.` };
	return {
		ok: true,
		folder: { path: real, device: String(identity.dev), inode: String(identity.ino) },
	};
}

/** Checks each trusted folder is still at its real path and still the same folder. */
export async function verifyTrustedFolders(
	folders: readonly TrustedFolder[],
): Promise<VerifiedFolders> {
	const checked = await Promise.all(
		folders.map(async (folder) => ({ path: folder.path, same: await isSameFolder(folder) })),
	);
	return {
		roots: checked.filter(({ same }) => same).map(({ path }) => path),
		changed: checked.filter(({ same }) => !same).map(({ path }) => path),
	};
}

/**
 * Whether `path` names a network share or a Windows device, which merely
 * looking at could have Windows sign in to another computer, as `\\server\…`,
 * `//server/…`, `\\?\…` and `\\.\…` do.
 */
export function isRemotePath(path: string): boolean {
	if (process.platform !== "win32") return false;
	return /^[\\/]{2}/.test(path) || /^\\\?\?\\/.test(path);
}

/** Whether `path` is `folder` or lies inside it, comparing paths as they are. */
export function isInside(folder: string, path: string): boolean {
	const fromFolder = relative(folder, path);
	return !(fromFolder === ".." || fromFolder.startsWith(`..${sep}`) || isAbsolute(fromFolder));
}

async function isSameFolder(folder: TrustedFolder): Promise<boolean> {
	if (isRemotePath(folder.path)) return false;
	try {
		if ((await realpath(folder.path)) !== folder.path) return false;
		const identity = await stat(folder.path, { bigint: true });
		return (
			identity.isDirectory() &&
			String(identity.dev) === folder.device &&
			String(identity.ino) === folder.inode
		);
	} catch {
		return false;
	}
}
