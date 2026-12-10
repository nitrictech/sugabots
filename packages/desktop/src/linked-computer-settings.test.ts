import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { LinkedComputerSettings, memberKey } from "./linked-computer-settings.ts";

const { getPath } = vi.hoisted(() => ({ getPath: vi.fn<() => string>() }));
vi.mock("electron", () => ({ app: { getPath } }));

test("keeps valid members and persists a new machine key before returning it", async () => {
	const store = await mkdtemp(join(tmpdir(), "sugabots-linked-computer-settings-"));
	try {
		getPath.mockReturnValue(store);
		const path = join(store, "linked-computers.json");
		const existing = memberKey("https://sugabots.example", "existing");
		const damaged = memberKey("https://sugabots.example", "damaged");
		const trusted = { path: join(store, "trusted"), device: "2", inode: "5" };
		await writeFile(
			path,
			JSON.stringify({
				[existing]: { machineKey: "existing-key", mcpServers: [], trustedFolders: [trusted] },
				[damaged]: { machineKey: null },
			}),
		);
		const settings = await LinkedComputerSettings.load();
		expect(settings.trustedFolders(existing)).toEqual([trusted]);
		expect(await settings.machineKey(existing)).toBe("existing-key");

		const newKey = await settings.machineKey(damaged);
		const stored: unknown = JSON.parse(await readFile(path, "utf8"));
		expect(stored).toMatchObject({
			[existing]: { machineKey: "existing-key", trustedFolders: [trusted] },
			[damaged]: { machineKey: newKey },
		});
		expect(await readdir(store)).toEqual(["linked-computers.json"]);
		expect(await (await LinkedComputerSettings.load()).machineKey(damaged)).toBe(newKey);
	} finally {
		await rm(store, { recursive: true, force: true });
	}
});
