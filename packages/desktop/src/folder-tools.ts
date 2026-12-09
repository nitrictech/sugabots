import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
	chmod,
	lstat,
	mkdir,
	open,
	readdir,
	realpath,
	rename,
	rm,
	stat,
	writeFile,
} from "node:fs/promises";
import { dirname, isAbsolute, join, parse } from "node:path";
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
import {
	isInside,
	isRemotePath,
	type TrustedFolder,
	type VerifiedFolders,
	verifyTrustedFolders,
} from "./trusted-folders.ts";

/** The handle the app's own tools are listed under, which no local MCP server may take. */
export const FOLDER_TOOLS_HANDLE = "files";

const DEFAULT_COMMAND_TIMEOUT_SECONDS = 120;
/** Under the Sugabots server's five-minute deadline for a request down the link, so a timed-out command still reports. */
const MAX_COMMAND_TIMEOUT_SECONDS = 240;

const DEFAULT_READ_BYTES = 256 * 1024;
const MAX_READ_BYTES = 1024 * 1024;

const MAX_LISTED_ENTRIES = 1000;

const OWNER_READ_WRITE = 0o600;
/** What a new file gets before the member's umask, as an editor would give it. */
const NEW_FILE_MODE = 0o666;
const PERMISSION_BITS = 0o7777;

/**
 * How a file is opened for reading: never through a symlink, since its path
 * was already followed to the real file, and without waiting on a FIFO or
 * device that appeared there since. Windows has neither flag.
 */
const READ_FLAGS =
	process.platform === "win32"
		? constants.O_RDONLY
		: constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;

/** What separates a path's names: either slash on Windows, only `/` elsewhere, where `\` may be part of a name. */
const NAME_SEPARATORS = process.platform === "win32" ? /[\\/]+/ : /\/+/;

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
export function folderTools(trustedFolders: readonly TrustedFolder[]): Tool[] {
	if (trustedFolders.length === 0) return [];
	const folders = `Trusted folders on this computer: ${trustedFolders.map(({ path }) => path).join(", ")}.`;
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
 * Calls the app's tool `toolName`. The trusted folders are checked to be the
 * folders the member trusted, and every path is followed through its symlinks
 * and refused unless it lies inside one of those that are.
 */
export async function callFolderTool(
	trustedFolders: readonly TrustedFolder[],
	toolName: string,
	args: Record<string, unknown> | undefined,
	signal: AbortSignal,
): Promise<CallToolResult> {
	const call = toolCall(toolName, args, signal);
	try {
		const folders = await verifyTrustedFolders(trustedFolders);
		if (folders.roots.length === 0) return toolError(changedFoldersNote(folders));
		return await call(folders);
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
): (folders: VerifiedFolders) => Promise<CallToolResult> {
	switch (toolName) {
		case "run_command": {
			const input = decodeInput(RunCommandInput, args);
			return (folders) => runCommand(folders, input, signal);
		}
		case "read_file": {
			const input = decodeInput(ReadFileInput, args);
			return (folders) => readFile(folders, input);
		}
		case "write_file": {
			const input = decodeInput(WriteFileInput, args);
			return (folders) => writeTextFile(folders, input);
		}
		case "list_folder": {
			const input = decodeInput(ListFolderInput, args);
			return (folders) => listFolder(folders, input);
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
	folders: VerifiedFolders,
	input: typeof RunCommandInput.Type,
	signal: AbortSignal,
): Promise<CallToolResult> {
	const folder = await resolveExisting(folders, input.folder);
	if (!folder.ok) return toolError(folder.message);
	if (!(await stat(folder.path)).isDirectory()) return toolError(`${input.folder} isn't a folder.`);
	const timeoutSeconds = Math.min(
		Math.max(input.timeoutSeconds ?? DEFAULT_COMMAND_TIMEOUT_SECONDS, 1),
		MAX_COMMAND_TIMEOUT_SECONDS,
	);
	const result = await runConfinedCommand({
		command: input.command,
		folder: folder.path,
		trustedFolders: folders.roots,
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

/**
 * Reads the start of a regular file as UTF-8 text. The file opened must be
 * the one checked, so a path swapped for a FIFO, a device or a symlink since
 * is refused rather than read.
 */
async function readFile(
	folders: VerifiedFolders,
	input: typeof ReadFileInput.Type,
): Promise<CallToolResult> {
	const file = await resolveExisting(folders, input.path);
	if (!file.ok) return toolError(file.message);
	const checked = await lstat(file.path);
	if (!checked.isFile()) return toolError(`${input.path} isn't a file.`);
	const maxBytes = Math.min(
		Math.max(Math.floor(input.maxBytes ?? DEFAULT_READ_BYTES), 1),
		MAX_READ_BYTES,
	);
	const handle = await open(file.path, READ_FLAGS);
	try {
		const opened = await handle.stat();
		if (!opened.isFile() || opened.dev !== checked.dev || opened.ino !== checked.ino) {
			return toolError(`${input.path} changed while it was being read.`);
		}
		const buffer = Buffer.alloc(Math.min(opened.size, maxBytes));
		const { bytesRead } = await handle.read(buffer, 0, buffer.byteLength, 0);
		const cut = opened.size > bytesRead;
		let text: string;
		try {
			// Streaming when cut, so a character split by the cut isn't taken for bad UTF-8.
			text = new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, bytesRead), {
				stream: cut,
			});
		} catch {
			return toolError(`${input.path} isn't UTF-8 text (${opened.size} bytes), so it isn't shown.`);
		}
		const note = cut ? `\n[Cut: the first ${bytesRead} of ${opened.size} bytes.]` : "";
		return { content: [{ type: "text", text: `${text}${note}` }] };
	} finally {
		await handle.close();
	}
}

/**
 * Writes to a new file beside the destination, readable by the member alone
 * until it's whole, then gives it the destination's mode and renames it over
 * the destination, so a hard link the destination shares with a file outside
 * the trusted folders is left pointing at the old contents.
 */
async function writeTextFile(
	folders: VerifiedFolders,
	input: typeof WriteFileInput.Type,
): Promise<CallToolResult> {
	const file = await resolveForWrite(folders, input.path);
	if (!file.ok) return toolError(file.message);
	const folder = dirname(file.path);
	await mkdir(folder, { recursive: true });
	const replaced = await stat(file.path).catch(() => undefined);
	// A name of fixed length, so a long destination name can't make it too long for the file system.
	const temporary = join(folder, `.sugabots-${randomUUID()}.tmp`);
	try {
		await writeFile(temporary, input.content, {
			encoding: "utf8",
			flag: "wx",
			mode: OWNER_READ_WRITE,
		});
		await chmod(
			temporary,
			replaced ? replaced.mode & PERMISSION_BITS : NEW_FILE_MODE & ~process.umask(),
		);
		await rename(temporary, file.path);
	} catch (error) {
		await rm(temporary, { force: true });
		throw error;
	}
	return {
		content: [
			{ type: "text", text: `Wrote ${Buffer.byteLength(input.content)} bytes to ${file.path}.` },
		],
	};
}

async function listFolder(
	folders: VerifiedFolders,
	input: typeof ListFolderInput.Type,
): Promise<CallToolResult> {
	const folder = await resolveExisting(folders, input.path);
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

/** Why `target` is refused before anything on disk is looked at, if it is. */
function refusedBeforeLooking(target: string): Resolved | undefined {
	if (isRemotePath(target)) {
		return { ok: false, message: `${target} is on another computer or a device, so it's refused.` };
	}
	if (!isAbsolute(target)) return { ok: false, message: `${target} isn't an absolute path.` };
	return undefined;
}

/** `target`, which must exist, followed through its symlinks, when that lies inside a trusted folder. */
async function resolveExisting(folders: VerifiedFolders, target: string): Promise<Resolved> {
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
async function resolveForWrite(folders: VerifiedFolders, target: string): Promise<Resolved> {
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

function insideTrusted(folders: VerifiedFolders, target: string, real: string): Resolved {
	if (folders.roots.some((root) => isInside(root, real))) return { ok: true, path: real };
	const leadsTo = real === target ? "" : ` (it leads to ${real})`;
	const changed = folders.changed.length > 0 ? ` ${changedFoldersNote(folders)}` : "";
	return {
		ok: false,
		message: `${target}${leadsTo} isn't inside a trusted folder. Trusted folders on this computer: ${folders.roots.join(", ")}.${changed}`,
	};
}

/** Which trusted folders can't be used until the member trusts them again. */
function changedFoldersNote({ changed }: VerifiedFolders): string {
	return `${changed.join(", ")} moved or changed since the member trusted ${changed.length === 1 ? "it" : "them"}, so the tools won't use ${changed.length === 1 ? "it" : "them"} until the member trusts ${changed.length === 1 ? "it" : "them"} again in the Sugabots app.`;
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
