import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, parse } from "node:path";
import {
	type CallToolResult,
	ErrorCode,
	McpError,
	type Tool,
	ToolSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { LINKED_COMPUTER_REQUEST_DEADLINE_MS } from "@sugabots/contracts/linked-computers";
import { Result, Schema } from "effect";
import { writeFileAtomically } from "./atomic-file.ts";
import {
	type CapturedOutput,
	type CommandResult,
	currentConfinement,
	describeConfinement,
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
/** Leave time for a timed-out command to report back down the link. */
const MAX_COMMAND_TIMEOUT_SECONDS = Math.floor((LINKED_COMPUTER_REQUEST_DEADLINE_MS * 0.8) / 1000);

const DEFAULT_READ_BYTES = 256 * 1024;
const MAX_READ_BYTES = 1024 * 1024;

const MAX_LISTED_ENTRIES = 1000;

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

const TrustedPath = Schema.String.annotate({
	description: "An absolute path inside a trusted folder.",
});
const ListTrustedFoldersInput = Schema.Record(Schema.String, Schema.Unknown);
const RunCommandInput = Schema.Struct({
	folder: Schema.String.annotate({
		description: "The absolute path of the folder to run in, inside a trusted folder.",
	}),
	command: Schema.String.annotate({ description: "The command line, run by the member's shell." }),
	timeoutSeconds: Schema.optionalKey(
		Schema.Finite.annotate({
			description: `How long it may run before it is killed: ${DEFAULT_COMMAND_TIMEOUT_SECONDS} seconds if left out, at most ${MAX_COMMAND_TIMEOUT_SECONDS}.`,
		}),
	),
});
const ReadFileInput = Schema.Struct({
	path: TrustedPath,
	maxBytes: Schema.optionalKey(
		Schema.Finite.annotate({
			description: `The most bytes to read: ${DEFAULT_READ_BYTES} if left out, at most ${MAX_READ_BYTES}.`,
		}),
	),
});
const WriteFileInput = Schema.Struct({
	path: TrustedPath,
	content: Schema.String.annotate({ description: "The file's new text." }),
});
const ListFolderInput = Schema.Struct({ path: TrustedPath });

/** A path the member's trusted folders allow, or why not. */
type Resolved =
	| { readonly ok: true; readonly path: string }
	| { readonly ok: false; readonly message: string };

/** The app's own tools for working in `trustedFolders`, named without their handle; none without a trusted folder. */
export function folderTools(trustedFolders: readonly TrustedFolder[]): Tool[] {
	if (trustedFolders.length === 0) return [];
	const findFolders = "Call files__list_trusted_folders first to find the trusted folders.";
	return [
		{
			name: "list_trusted_folders",
			description:
				"Lists the absolute paths of the member's trusted folders and explains how commands are confined on this computer.",
			inputSchema: toolInputSchema(ListTrustedFoldersInput),
			annotations: { readOnlyHint: true },
		},
		{
			name: "run_command",
			description: `Runs a shell command on the member's computer, in a trusted folder, and returns its exit code, stdout and stderr (each cut to ${MAX_OUTPUT_BYTES / 1024} KB). ${findFolders}`,
			inputSchema: toolInputSchema(RunCommandInput),
			annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
		},
		{
			name: "read_file",
			description: `Reads a text file on the member's computer. ${findFolders}`,
			inputSchema: toolInputSchema(ReadFileInput),
			annotations: { readOnlyHint: true },
		},
		{
			name: "write_file",
			description: `Writes a text file on the member's computer, replacing it if it exists and making any folders it needs. ${findFolders}`,
			inputSchema: toolInputSchema(WriteFileInput),
			annotations: { readOnlyHint: false, destructiveHint: true },
		},
		{
			name: "list_folder",
			description: `Lists a folder on the member's computer: each entry's name and kind. ${findFolders}`,
			inputSchema: toolInputSchema(ListFolderInput),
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
		if (toolName !== "list_trusted_folders" && folders.roots.length === 0) {
			return toolError(
				folders.changed.length > 0 ? changedFoldersNote(folders) : "There are no trusted folders.",
			);
		}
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
		case "list_trusted_folders":
			decodeInput(ListTrustedFoldersInput, args);
			return async (folders) => {
				const paths = folders.roots.join("\n") || "There are no usable trusted folders.";
				const text =
					folders.changed.length > 0 ? `${paths}\n\n${changedFoldersNote(folders)}` : paths;
				const { bot } = describeConfinement(currentConfinement(folders.roots));
				return { content: [{ type: "text", text: `${text}\n\n${bot}` }] };
			};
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
	await writeFileAtomically(
		file.path,
		input.content,
		replaced ? replaced.mode & PERMISSION_BITS : NEW_FILE_MODE & ~process.umask(),
	);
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
		message: `${target}${leadsTo} isn't inside a trusted folder. Call files__list_trusted_folders to find them.${changed}`,
	};
}

/** Which trusted folders can't be used until the member trusts them again. */
function changedFoldersNote({ changed }: VerifiedFolders): string {
	return `${changed.join(", ")} moved or changed since the member trusted ${changed.length === 1 ? "it" : "them"}, so the tools won't use ${changed.length === 1 ? "it" : "them"} until the member trusts ${changed.length === 1 ? "it" : "them"} again in the Sugabots app.`;
}

function toolInputSchema(schema: Schema.ConstraintDecoder<unknown>): Tool["inputSchema"] {
	const standard = Schema.toStandardJSONSchemaV1(Schema.toStandardSchemaV1(schema));
	return ToolSchema.shape.inputSchema.parse(
		standard["~standard"].jsonSchema.input({ target: "draft-2020-12" }),
	);
}

function decodeInput<A>(
	schema: Schema.Codec<A, unknown>,
	args: Record<string, unknown> | undefined,
): A {
	const decoded = Schema.decodeResult(schema)(args ?? {});
	if (Result.isFailure(decoded))
		throw new McpError(
			ErrorCode.InvalidParams,
			`The tool's arguments don't match its input schema: ${decoded.failure.message}`,
		);
	return decoded.success;
}

function toolError(text: string): CallToolResult {
	return { content: [{ type: "text", text }], isError: true };
}
