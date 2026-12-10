import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { callFolderTool, folderTools } from "./folder-tools.ts";
import { folderToTrust } from "./trusted-folders.ts";

test("publishes schemas and keeps trusted paths out of the tool listing", async () => {
	const folder = await mkdtemp(join(tmpdir(), "sugabots-folder-tools-"));
	try {
		const trusted = await folderToTrust(folder);
		if (!trusted.ok) throw new Error(trusted.message);
		const tools = folderTools([trusted.folder]);
		expect(JSON.stringify(tools)).not.toContain(JSON.stringify(trusted.folder.path).slice(1, -1));
		expect(tools.find(({ name }) => name === "list_trusted_folders")).toMatchObject({
			inputSchema: { type: "object" },
			annotations: { readOnlyHint: true },
		});
		expect(tools.find(({ name }) => name === "read_file")?.inputSchema).toMatchObject({
			properties: { path: { type: "string" }, maxBytes: { type: "number" } },
			required: ["path"],
		});
		const result = await callFolderTool(
			[trusted.folder],
			"list_trusted_folders",
			{},
			new AbortController().signal,
		);
		expect(result.content).toContainEqual({
			type: "text",
			text: expect.stringContaining(trusted.folder.path),
		});
	} finally {
		await rm(folder, { recursive: true, force: true });
	}
});

test("identifies the rejected field in invalid tool input", async () => {
	await expect(
		callFolderTool(
			[],
			"read_file",
			{ path: "file", maxBytes: "many" },
			new AbortController().signal,
		),
	).rejects.toThrow('["maxBytes"]');
});
