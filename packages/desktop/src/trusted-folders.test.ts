import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
	folderToTrust,
	resolveExisting,
	resolveForWrite,
	type VerifiedFolders,
	verifyTrustedFolders,
} from "./trusted-folders.ts";

describe("trusted folder paths", () => {
	let temporary: string;
	let root: string;
	let outside: string;
	let folders: VerifiedFolders;

	beforeEach(async () => {
		temporary = await realpath(await mkdtemp(join(tmpdir(), "sugabots-trusted-folders-")));
		root = join(temporary, "trusted");
		outside = join(temporary, "trusted-other");
		await mkdir(root);
		await mkdir(outside);
		await writeFile(join(root, "inside.txt"), "inside");
		await writeFile(join(outside, "outside.txt"), "outside");
		const trusted = await folderToTrust(root);
		if (!trusted.ok) throw new Error(trusted.message);
		folders = await verifyTrustedFolders([trusted.folder]);
	});

	afterEach(async () => {
		await rm(temporary, { recursive: true, force: true });
	});

	test("resolves existing paths inside a trusted folder", async () => {
		const path = join(root, "inside.txt");
		await expect(resolveExisting(folders, path)).resolves.toEqual({ ok: true, path });
	});

	test("refuses paths outside a trusted folder, even when its name shares a prefix", async () => {
		const path = join(outside, "outside.txt");
		await expect(resolveExisting(folders, path)).resolves.toMatchObject({ ok: false });
		await expect(resolveForWrite(folders, path)).resolves.toMatchObject({ ok: false });
	});

	test("refuses traversal outside a trusted folder and dot segments in write paths", async () => {
		const path = [root, "..", "trusted-other", "outside.txt"].join(sep);
		await expect(resolveExisting(folders, path)).resolves.toMatchObject({ ok: false });
		const inside = [root, "..", "trusted", "inside.txt"].join(sep);
		await expect(resolveForWrite(folders, inside)).resolves.toMatchObject({
			ok: false,
			message: expect.stringContaining("has . or .. in it"),
		});
	});

	test("refuses reads and new writes through a link leading outside a trusted folder", async () => {
		const link = join(root, "link");
		await symlink(outside, link, "junction");
		await expect(resolveExisting(folders, join(link, "outside.txt"))).resolves.toMatchObject({
			ok: false,
		});
		await expect(resolveForWrite(folders, join(link, "new.txt"))).resolves.toMatchObject({
			ok: false,
		});
	});

	test("resolves a new file in a new directory inside a trusted folder", async () => {
		const path = join(root, "new", "file.txt");
		await expect(resolveForWrite(folders, path)).resolves.toEqual({ ok: true, path });
	});

	test.each([
		String.raw`\\server\share\file.txt`,
		"//server/share/file.txt",
		String.raw`\\?\C:\file.txt`,
		String.raw`\\.\PhysicalDrive0`,
	])("refuses Windows network and device path %s before resolving it", async (path) => {
		// Exercise the Windows guard without asking the operating system to open a share.
		const platform = Object.getOwnPropertyDescriptor(process, "platform");
		if (!platform) throw new Error("Missing Node platform descriptor");
		Object.defineProperty(process, "platform", { ...platform, value: "win32" });
		try {
			const refusal = {
				ok: false,
				message: expect.stringContaining("another computer or a device"),
			};
			await expect(resolveExisting(folders, path)).resolves.toMatchObject(refusal);
			await expect(resolveForWrite(folders, path)).resolves.toMatchObject(refusal);
		} finally {
			Object.defineProperty(process, "platform", platform);
		}
	});
});
