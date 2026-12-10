import { lstat, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, parse, relative, sep } from "node:path";
import { Schema } from "effect";
import type { DesktopResult } from "./result.ts";

/** What separates a path's names: either slash on Windows, only `/` elsewhere, where `\` may be part of a name. */
const NAME_SEPARATORS = process.platform === "win32" ? /[\\/]+/ : /\/+/;

type ResolvedPath = DesktopResult<{ readonly path: string }>;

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

/**
 * `folder` as the member may trust it, followed through its symlinks: not a
 * network path, not the root of a drive, and not the home directory or one
 * holding it, which would hand over every file the member has.
 */
export async function folderToTrust(
	folder: string,
): Promise<DesktopResult<{ readonly folder: TrustedFolder }>> {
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

/** Why `target` is refused before anything on disk is looked at, if it is. */
function refusedBeforeLooking(target: string): ResolvedPath | undefined {
	if (isRemotePath(target)) {
		return { ok: false, message: `${target} is on another computer or a device, so it's refused.` };
	}
	if (!isAbsolute(target)) return { ok: false, message: `${target} isn't an absolute path.` };
	return undefined;
}

/** `target`, which must exist, followed through its symlinks, when that lies inside a trusted folder. */
export async function resolveExisting(
	folders: VerifiedFolders,
	target: string,
): Promise<ResolvedPath> {
	const refused = refusedBeforeLooking(target);
	if (refused) return refused;
	const real = await realpath(target).catch(() => undefined);
	if (!real) return { ok: false, message: `${target} doesn't exist.` };
	return insideTrusted(folders, target, real);
}

/**
 * Where writing `target` would write, when that lies inside a trusted folder.
 * Each name that exists is followed through its symlinks before the next is
 * added, and only names that don't exist are added as they are, so no link
 * can lead the write anywhere the check didn't see. `.` and `..` are refused.
 */
export async function resolveForWrite(
	folders: VerifiedFolders,
	target: string,
): Promise<ResolvedPath> {
	const refused = refusedBeforeLooking(target);
	if (refused) return refused;
	const { root } = parse(target);
	const names = target
		.slice(root.length)
		.split(NAME_SEPARATORS)
		.filter((name) => name !== "");
	if (names.length === 0) return { ok: false, message: `${target} is a folder.` };
	if (names.some((name) => name === "." || name === "..")) {
		return { ok: false, message: `${target} has . or .. in it. Give the path without them.` };
	}
	let current = root;
	for (const [index, name] of names.entries()) {
		const next = join(current, name);
		const found = await lstat(next).catch(() => undefined);
		if (!found) return insideTrusted(folders, target, join(next, ...names.slice(index + 1)));
		const real = await realpath(next).catch(() => undefined);
		// A symlink to nothing would have the write make its target, wherever it is.
		if (!real) return { ok: false, message: `${next} is a link to something that doesn't exist.` };
		const isFolder = (await stat(real)).isDirectory();
		const last = index === names.length - 1;
		if (last && isFolder) return { ok: false, message: `${target} is a folder.` };
		if (last) return insideTrusted(folders, target, real);
		if (!isFolder) return { ok: false, message: `${next} isn't a folder.` };
		current = real;
	}
	return { ok: false, message: `${target} is a folder.` };
}

function insideTrusted(folders: VerifiedFolders, target: string, real: string): ResolvedPath {
	if (folders.roots.some((root) => isInside(root, real))) return { ok: true, path: real };
	const leadsTo = real === target ? "" : ` (it leads to ${real})`;
	const changed = folders.changed.length > 0 ? ` ${changedFoldersNote(folders)}` : "";
	return {
		ok: false,
		message: `${target}${leadsTo} isn't inside a trusted folder. Call files__list_trusted_folders to find them.${changed}`,
	};
}

/** Which trusted folders can't be used until the member trusts them again. */
export function changedFoldersNote({ changed }: VerifiedFolders): string {
	return `${changed.join(", ")} moved or changed since the member trusted ${changed.length === 1 ? "it" : "them"}, so the tools won't use ${changed.length === 1 ? "it" : "them"} until the member trusts ${changed.length === 1 ? "it" : "them"} again in the Sugabots app.`;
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
