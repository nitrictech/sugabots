import { lstat, mkdir, open, readdir, realpath, stat, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import {
	type CallToolResult,
	ErrorCode,
	McpError,
	type Tool,
} from "@modelcontextprotocol/sdk/types.js";
import { Option, Schema } from "effect";
import {
	type CapturedOutput,
	type CommandResult,
	currentConfinement,
	MAX_OUTPUT_BYTES,
	runConfinedCommand,
} from "./confined-commands.ts";

/** The handle the app's own tools are listed under, which no local MCP server may take. */
export const FOLDER_TOOLS_HANDLE = "files";

const DEFAULT_COMMAND_TIMEOUT_SECONDS = 120;
/** Under the Sugabots server's five-minute deadline for a request down the link, so a timed-out command still reports. */
const MAX_COMMAND_TIMEOUT_SECONDS = 240;

const DEFAULT_READ_BYTES = 256 * 1024;
const MAX_READ_BYTES = 1024 * 1024;

const MAX_LISTED_ENTRIES = 1000;

const RunCommandInput = Schema.Struct({
	folder: Schema.String,
	command: Schema.String,
	timeoutSeconds: Schema.optional(Schema.Finite),
});
const ReadFileInput = Schema.Struct({
	path: Schema.String,
	maxBytes: Schema.optional(Schema.Finite),
});
const WriteFileInput = Schema.Struct({ path: Schema.String, content: Schema.String });
const ListFolderInput = Schema.Struct({ path: Schema.String });

/** A path the member's trusted folders allow, or why not. */
type Resolved =
	| { readonly ok: true; readonly path: string }
	| { readonly ok: false; readonly message: string };

/** The app's own tools for working in `trustedFolders`, named without their handle; none without a trusted folder. */
export function folderTools(trustedFolders: readonly string[]): Tool[] {
	if (trustedFolders.length === 0) return [];
	const folders = `Trusted folders on this computer: ${trustedFolders.join(", ")}.`;
	const path = { type: "string", description: "An absolute path inside a trusted folder." };
	return [
		{
			name: "run_command",
			description: `Runs a shell command on the member's computer, in a trusted folder, and returns its exit code, stdout and stderr (each cut to ${MAX_OUTPUT_BYTES / 1024} KB). ${commandConfinement()} ${folders}`,
			inputSchema: {
				type: "object",
				properties: {
					folder: {
						type: "string",
						description: "The absolute path of the folder to run in, inside a trusted folder.",
					},
					command: { type: "string", description: "The command line, run by the member's shell." },
					timeoutSeconds: {
						type: "number",
						description: `How long it may run before it is killed: ${DEFAULT_COMMAND_TIMEOUT_SECONDS} seconds if left out, at most ${MAX_COMMAND_TIMEOUT_SECONDS}.`,
					},
				},
				required: ["folder", "command"],
			},
			annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
		},
		{
			name: "read_file",
			description: `Reads a text file on the member's computer. ${folders}`,
			inputSchema: {
				type: "object",
				properties: {
					path,
					maxBytes: {
						type: "number",
						description: `The most bytes to read: ${DEFAULT_READ_BYTES} if left out, at most ${MAX_READ_BYTES}.`,
					},
				},
				required: ["path"],
			},
			annotations: { readOnlyHint: true },
		},
		{
			name: "write_file",
			description: `Writes a text file on the member's computer, replacing it if it exists and making any folders it needs. ${folders}`,
			inputSchema: {
				type: "object",
				properties: { path, content: { type: "string", description: "The file's new text." } },
				required: ["path", "content"],
			},
			annotations: { readOnlyHint: false, destructiveHint: true },
		},
		{
			name: "list_folder",
			description: `Lists a folder on the member's computer: each entry's name and kind. ${folders}`,
			inputSchema: { type: "object", properties: { path }, required: ["path"] },
			annotations: { readOnlyHint: true },
		},
	];
}

/**
 * Calls the app's tool `toolName`. Every path is followed through its
 * symlinks first and refused unless it lies inside one of `trustedFolders`.
 */
export async function callFolderTool(
	trustedFolders: readonly string[],
	toolName: string,
	args: Record<string, unknown> | undefined,
	signal: AbortSignal,
): Promise<CallToolResult> {
	const call = toolCall(toolName, args, signal);
	try {
		return await call(trustedFolders);
	} catch (error) {
		// Such as a file the member can't read: the bot is told, as it would be by a server's tool.
		return toolError(error instanceof Error ? error.message : String(error));
	}
}

/** The call `toolName` names, with its arguments checked against its input schema. */
function toolCall(
	toolName: string,
	args: Record<string, unknown> | undefined,
	signal: AbortSignal,
): (trustedFolders: readonly string[]) => Promise<CallToolResult> {
	switch (toolName) {
		case "run_command": {
			const input = decodeInput(RunCommandInput, args);
			return (trustedFolders) => runCommand(trustedFolders, input, signal);
		}
		case "read_file": {
			const input = decodeInput(ReadFileInput, args);
			return (trustedFolders) => readFile(trustedFolders, input);
		}
		case "write_file": {
			const input = decodeInput(WriteFileInput, args);
			return (trustedFolders) => writeTextFile(trustedFolders, input);
		}
		case "list_folder": {
			const input = decodeInput(ListFolderInput, args);
			return (trustedFolders) => listFolder(trustedFolders, input);
		}
		default:
			throw new McpError(ErrorCode.InvalidParams, `No tool ${FOLDER_TOOLS_HANDLE}__${toolName}`);
	}
}

/** What `run_command`'s description says about how commands are confined here. */
function commandConfinement(): string {
	const confinement = currentConfinement();
	switch (confinement.kind) {
		case "bubblewrap":
			return "It runs confined by bubblewrap: it can change only the trusted folders and its own /tmp, sees the rest of the system read-only and little of the home directory, and has the network.";
		case "seatbelt":
			return "It runs confined by macOS: it can read anything the member can, but change only the trusted folders and temporary folders, and has the network.";
		case "unconfined":
			return "It runs unconfined, on Windows: it can do anything the member can, inside the trusted folders or not.";
		case "unavailable":
			return confinement.reason;
	}
}

async function runCommand(
	trustedFolders: readonly string[],
	input: typeof RunCommandInput.Type,
	signal: AbortSignal,
): Promise<CallToolResult> {
	const folder = await resolveExisting(trustedFolders, input.folder);
	if (!folder.ok) return toolError(folder.message);
	if (!(await stat(folder.path)).isDirectory()) return toolError(`${input.folder} isn't a folder.`);
	const timeoutSeconds = Math.min(
		Math.max(input.timeoutSeconds ?? DEFAULT_COMMAND_TIMEOUT_SECONDS, 1),
		MAX_COMMAND_TIMEOUT_SECONDS,
	);
	const result = await runConfinedCommand({
		command: input.command,
		folder: folder.path,
		trustedFolders: await realTrustedFolders(trustedFolders),
		timeoutMs: timeoutSeconds * 1000,
		signal,
	});
	if ("refused" in result) return toolError(result.refused);
	return {
		content: [{ type: "text", text: commandReport(result, timeoutSeconds) }],
		isError: result.ending.kind !== "exited",
	};
}

function commandReport({ ending, stdout, stderr }: CommandResult, timeoutSeconds: number): string {
	const outcome = (() => {
		switch (ending.kind) {
			case "exited":
				return ending.exitCode === null
					? `Ended by signal ${ending.signal ?? "unknown"}.`
					: `Exit code ${ending.exitCode}.`;
			case "timedOut":
				return `Killed after ${timeoutSeconds} seconds, with everything it started.`;
			case "cancelled":
				return "Killed because the request was cancelled.";
			case "failedToStart":
				return `The shell couldn't start: ${ending.reason}`;
		}
	})();
	return [outcome, "--- stdout ---", outputText(stdout), "--- stderr ---", outputText(stderr)].join(
		"\n",
	);
}

function outputText({ text, totalBytes }: CapturedOutput): string {
	if (totalBytes <= MAX_OUTPUT_BYTES) return text;
	return `${text}\n[Cut: the first ${MAX_OUTPUT_BYTES} of ${totalBytes} bytes.]`;
}

async function readFile(
	trustedFolders: readonly string[],
	input: typeof ReadFileInput.Type,
): Promise<CallToolResult> {
	const file = await resolveExisting(trustedFolders, input.path);
	if (!file.ok) return toolError(file.message);
	const { size } = await stat(file.path);
	const maxBytes = Math.min(
		Math.max(Math.floor(input.maxBytes ?? DEFAULT_READ_BYTES), 1),
		MAX_READ_BYTES,
	);
	const handle = await open(file.path, "r");
	try {
		if (!(await handle.stat()).isFile()) return toolError(`${input.path} isn't a file.`);
		const buffer = Buffer.alloc(Math.min(size, maxBytes));
		const { bytesRead } = await handle.read(buffer, 0, buffer.byteLength, 0);
		const bytes = buffer.subarray(0, bytesRead);
		if (bytes.includes(0))
			return toolError(`${input.path} looks binary (${size} bytes), so it isn't shown.`);
		const cut = size > bytesRead ? `\n[Cut: the first ${bytesRead} of ${size} bytes.]` : "";
		return { content: [{ type: "text", text: `${bytes.toString("utf8")}${cut}` }] };
	} finally {
		await handle.close();
	}
}

async function writeTextFile(
	trustedFolders: readonly string[],
	input: typeof WriteFileInput.Type,
): Promise<CallToolResult> {
	const file = await resolveForWrite(trustedFolders, input.path);
	if (!file.ok) return toolError(file.message);
	await mkdir(dirname(file.path), { recursive: true });
	await writeFile(file.path, input.content, "utf8");
	return {
		content: [
			{ type: "text", text: `Wrote ${Buffer.byteLength(input.content)} bytes to ${file.path}.` },
		],
	};
}

async function listFolder(
	trustedFolders: readonly string[],
	input: typeof ListFolderInput.Type,
): Promise<CallToolResult> {
	const folder = await resolveExisting(trustedFolders, input.path);
	if (!folder.ok) return toolError(folder.message);
	if (!(await stat(folder.path)).isDirectory()) return toolError(`${input.path} isn't a folder.`);
	const entries = (await readdir(folder.path, { withFileTypes: true })).sort((a, b) =>
		a.name.localeCompare(b.name),
	);
	const lines = entries.slice(0, MAX_LISTED_ENTRIES).map((entry) => {
		if (entry.isDirectory()) return `${entry.name}/`;
		if (entry.isSymbolicLink()) return `${entry.name} (link)`;
		return entry.name;
	});
	if (entries.length > MAX_LISTED_ENTRIES) {
		lines.push(`[Cut: the first ${MAX_LISTED_ENTRIES} of ${entries.length} entries.]`);
	}
	const text =
		lines.length === 0 ? `${folder.path} is empty.` : `${folder.path}:\n${lines.join("\n")}`;
	return { content: [{ type: "text", text }] };
}

/** `target`, which must exist, followed through its symlinks, when that lies inside a trusted folder. */
async function resolveExisting(
	trustedFolders: readonly string[],
	target: string,
): Promise<Resolved> {
	if (!isAbsolute(target)) return { ok: false, message: `${target} isn't an absolute path.` };
	const real = await realpath(target).catch(() => undefined);
	if (!real) return { ok: false, message: `${target} doesn't exist.` };
	return insideTrusted(trustedFolders, target, real);
}

/**
 * Where writing `target` would write, when that lies inside a trusted folder:
 * the file a symlink at `target` leads to, or `target` under its nearest
 * folder that exists, followed through its symlinks.
 */
async function resolveForWrite(
	trustedFolders: readonly string[],
	target: string,
): Promise<Resolved> {
	if (!isAbsolute(target)) return { ok: false, message: `${target} isn't an absolute path.` };
	const existing = await lstat(target).catch(() => undefined);
	if (existing?.isDirectory()) return { ok: false, message: `${target} is a folder.` };
	if (existing) {
		const real = await realpath(target).catch(() => undefined);
		// A symlink to nothing would have the write make its target, wherever it is.
		if (!real)
			return { ok: false, message: `${target} is a link to something that doesn't exist.` };
		return insideTrusted(trustedFolders, target, real);
	}
	const missing: string[] = [basename(target)];
	let ancestor = dirname(target);
	for (;;) {
		const real = await realpath(ancestor).catch(() => undefined);
		if (real) return insideTrusted(trustedFolders, target, join(real, ...missing));
		const parent = dirname(ancestor);
		if (parent === ancestor) return { ok: false, message: `${target} has no folder that exists.` };
		missing.unshift(basename(ancestor));
		ancestor = parent;
	}
}

async function insideTrusted(
	trustedFolders: readonly string[],
	target: string,
	real: string,
): Promise<Resolved> {
	const folders = await realTrustedFolders(trustedFolders);
	const inside = folders.some((folder) => {
		const fromFolder = relative(folder, real);
		const outside =
			fromFolder === ".." || fromFolder.startsWith(`..${sep}`) || isAbsolute(fromFolder);
		return !outside;
	});
	if (inside) return { ok: true, path: real };
	const leadsTo = real === target ? "" : ` (it leads to ${real})`;
	return {
		ok: false,
		message: `${target}${leadsTo} isn't inside a trusted folder. Trusted folders on this computer: ${trustedFolders.join(", ")}.`,
	};
}

/** The trusted folders that still exist, by their real paths now. */
async function realTrustedFolders(trustedFolders: readonly string[]): Promise<string[]> {
	const real = await Promise.all(
		trustedFolders.map((folder) => realpath(folder).catch(() => undefined)),
	);
	return real.filter((folder) => folder !== undefined);
}

function decodeInput<A>(
	schema: Schema.Codec<A, unknown>,
	args: Record<string, unknown> | undefined,
): A {
	const decoded = Schema.decodeOption(schema)(args ?? {});
	if (Option.isNone(decoded))
		throw new McpError(
			ErrorCode.InvalidParams,
			"The tool's arguments don't match its input schema.",
		);
	return decoded.value;
}

function toolError(text: string): CallToolResult {
	return { content: [{ type: "text", text }], isError: true };
}
