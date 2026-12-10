import { type ChildProcess, spawn } from "node:child_process";
import { accessSync, constants, realpathSync, statSync } from "node:fs";
import { chmod, mkdtemp, readdir, rm } from "node:fs/promises";
import { homedir, tmpdir, userInfo } from "node:os";
import { delimiter, dirname, isAbsolute, join, parse, resolve } from "node:path";
import type { DesktopResult } from "./result.ts";
import { isInside } from "./trusted-folders.ts";

/** The most of each of a command's stdout and stderr kept; the rest is counted and dropped. */
export const MAX_OUTPUT_BYTES = 256 * 1024;

/**
 * How the app keeps a command to the trusted folders on this operating
 * system: bubblewrap on Linux, a Seatbelt profile on macOS, nothing on Windows,
 * and no commands at all on a Linux without bubblewrap.
 */
export type Confinement =
	| { readonly kind: "bubblewrap"; readonly bwrap: string }
	| { readonly kind: "seatbelt" }
	| { readonly kind: "unconfined" }
	| { readonly kind: "unavailable"; readonly reason: string };

/** Explains the same confinement to the member and to their bot. */
export function describeConfinement(confinement: Confinement): {
	member: { text: string; warning: boolean };
	bot: string;
} {
	switch (confinement.kind) {
		case "bubblewrap":
			return {
				member: {
					warning: false,
					text: "Commands run in bubblewrap: they can change only your trusted folders and their own /tmp, and see little of your home folder.",
				},
				bot: "Commands run in bubblewrap: they can change only the trusted folders and their own /tmp, see the rest of the system read-only and little of the home directory, and have the network.",
			};
		case "seatbelt":
			return {
				member: {
					warning: false,
					text: "Commands run confined by macOS: they can read your files, but change only your trusted folders and temporary folders.",
				},
				bot: "Commands run confined by macOS: they can read anything the member can, but change only the trusted folders and temporary folders, and have the network.",
			};
		case "unconfined":
			return {
				member: {
					warning: true,
					text: "On Windows, commands run unconfined: they can do anything you can, inside your trusted folders or not.",
				},
				bot: "Commands run unconfined on Windows: they can do anything the member can, inside the trusted folders or not.",
			};
		case "unavailable":
			return { member: { warning: true, text: confinement.reason }, bot: confinement.reason };
	}
}

/** How a command ended. */
export type CommandEnding =
	| { readonly kind: "exited"; readonly exitCode: number | null; readonly signal: string | null }
	| { readonly kind: "timedOut" }
	| { readonly kind: "cancelled" }
	| { readonly kind: "failedToStart"; readonly reason: string };

/** At most {@link MAX_OUTPUT_BYTES} of one of a command's outputs, and how much there was in all. */
export interface CapturedOutput {
	readonly text: string;
	readonly totalBytes: number;
}

export interface CommandResult {
	readonly ending: CommandEnding;
	readonly stdout: CapturedOutput;
	readonly stderr: CapturedOutput;
}

/** How to start one command, and what to tidy up after it. */
interface PreparedCommand {
	readonly file: string;
	readonly args: readonly string[];
	readonly env: NodeJS.ProcessEnv;
	readonly cleanUp: () => Promise<void>;
}

const MISSING_BUBBLEWRAP =
	"Commands are off on this computer until bubblewrap is installed. Install the bubblewrap package, which provides `bwrap`, then try again.";

/** Where the system keeps `bwrap`, which a command can't write to; looked in before PATH. */
const SYSTEM_PROGRAM_FOLDERS = ["/usr/bin", "/bin", "/run/current-system/sw/bin"];

/** The system, read-only inside bubblewrap: what any program needs to run, on NixOS and on other distributions. */
const SYSTEM_PATHS = [
	"/nix",
	"/usr",
	"/bin",
	"/sbin",
	"/lib",
	"/lib32",
	"/lib64",
	"/etc",
	"/opt",
	"/sys",
	"/run/current-system",
	"/run/wrappers",
	// Where /etc/resolv.conf points on systemd-resolved systems.
	"/run/systemd/resolve",
];

/** Read-only inside bubblewrap, under the otherwise hidden home directory: who the member is to git. */
const HOME_READ_ONLY = [".gitconfig", ".config/git"];

/** Read, write and search for the owner alone. */
const OWNER_FULL_ACCESS = 0o700;

/** Where a command inside bubblewrap keeps temporary files: its own /tmp. */
const BUBBLEWRAP_TEMPORARY_FOLDER = "/tmp";

/** The writable places outside the trusted folders and the command's own temporary folder that the Seatbelt profile allows. */
const MACOS_WRITABLE_SUBPATHS = ["/private/tmp", "/dev/fd"];
const MACOS_WRITABLE_FILES = ["/dev/null", "/dev/zero", "/dev/dtracehelper", "/dev/tty"];
/** macOS's program that runs another confined by a Seatbelt profile. */
const SEATBELT_PROGRAM = "/usr/bin/sandbox-exec";

/** The environment a command gets, beside HOME and TMPDIR, which the app sets: nothing that could carry a secret or a socket. */
const PASSED_ENVIRONMENT = ["PATH", "USER", "LOGNAME", "SHELL", "LANG", "TERM"];
/** Windows needs a few more to start programs at all. */
const PASSED_WINDOWS_ENVIRONMENT = [
	"PATH",
	"PATHEXT",
	"SYSTEMROOT",
	"SYSTEMDRIVE",
	"WINDIR",
	"COMSPEC",
	"USERNAME",
	"USERPROFILE",
	"HOMEDRIVE",
	"HOMEPATH",
	"TEMP",
	"TMP",
];

/** The owner of the system's own files, as which a fallback `bwrap` from PATH must be owned. */
const ROOT_USER_ID = 0;

/**
 * How this machine confines commands now. Bubblewrap is looked for afresh
 * each time, since a link to it may have changed since, and installing it
 * then takes effect without a restart.
 */
export function currentConfinement(trustedFolders: readonly string[] = []): Confinement {
	if (process.platform === "darwin") return { kind: "seatbelt" };
	if (process.platform === "win32") return { kind: "unconfined" };
	if (process.platform !== "linux") {
		return { kind: "unavailable", reason: `Commands aren't supported on ${process.platform}.` };
	}
	const bwrap = findBubblewrap(trustedFolders);
	return bwrap
		? { kind: "bubblewrap", bwrap }
		: { kind: "unavailable", reason: MISSING_BUBBLEWRAP };
}

/**
 * Runs `command` through the member's shell in `folder`, confined to
 * `trustedFolders` as {@link currentConfinement} says, until it exits, runs
 * past `timeoutMs` or `signal` aborts. A command that doesn't exit is killed
 * with everything it started.
 */
export async function runConfinedCommand(options: {
	readonly command: string;
	readonly folder: string;
	readonly trustedFolders: readonly string[];
	readonly timeoutMs: number;
	readonly signal: AbortSignal;
}): Promise<DesktopResult<CommandResult>> {
	const confinement = currentConfinement(options.trustedFolders);
	if (confinement.kind === "unavailable") return { ok: false, message: confinement.reason };
	const prepared = await prepareCommand(confinement, options);
	try {
		return { ok: true, ...(await runPrepared(prepared, options)) };
	} finally {
		// Never fails, so tidying up can't take the place of the command's result.
		await prepared.cleanUp();
	}
}

function runPrepared(
	{ file, args, env }: PreparedCommand,
	options: { readonly folder: string; readonly timeoutMs: number; readonly signal: AbortSignal },
): Promise<CommandResult> {
	const child = spawn(file, args, {
		cwd: options.folder,
		env,
		// Its own process group, so the whole tree can be killed at once.
		detached: process.platform !== "win32",
		stdio: ["ignore", "pipe", "pipe"],
		windowsVerbatimArguments: process.platform === "win32",
		windowsHide: true,
	});
	const stdout = capture(child.stdout);
	const stderr = capture(child.stderr);
	return new Promise((resolve) => {
		let ending: CommandEnding | undefined;
		const end = (cause: CommandEnding) => {
			ending ??= cause;
			killTree(child);
		};
		const timer = setTimeout(() => end({ kind: "timedOut" }), options.timeoutMs);
		const cancel = () => end({ kind: "cancelled" });
		options.signal.addEventListener("abort", cancel, { once: true });
		if (options.signal.aborted) cancel();
		// Once the shell exits, whatever it left running in the background goes too, so its output ends.
		child.on("exit", (exitCode, signal) => end({ kind: "exited", exitCode, signal }));
		const finish = () => {
			clearTimeout(timer);
			options.signal.removeEventListener("abort", cancel);
			resolve({
				ending: ending ?? { kind: "exited", exitCode: null, signal: null },
				stdout: stdout(),
				stderr: stderr(),
			});
		};
		child.on("close", finish);
		// A shell that couldn't be started never closes.
		child.on("error", (error) => {
			ending ??= { kind: "failedToStart", reason: error.message };
			finish();
		});
	});
}

/** The program, arguments and environment that run `command` in the member's shell under `confinement`. */
async function prepareCommand(
	confinement: Exclude<Confinement, { kind: "unavailable" }>,
	{
		command,
		folder,
		trustedFolders,
	}: { command: string; folder: string; trustedFolders: readonly string[] },
): Promise<PreparedCommand> {
	const nothingToCleanUp = async () => {};
	if (confinement.kind === "unconfined") {
		return {
			file: process.env.ComSpec ?? "cmd.exe",
			args: ["/d", "/s", "/c", `"${command}"`],
			env: passedEnvironment(PASSED_WINDOWS_ENVIRONMENT),
			cleanUp: nothingToCleanUp,
		};
	}
	const shell = memberShell();
	if (confinement.kind === "seatbelt") {
		// Its own temporary folder, rather than the member's, which holds every app's temporary files.
		const temporary = await mkdtemp(join(realTemporaryFolder(), "sugabots-command-"));
		return {
			file: SEATBELT_PROGRAM,
			// A login shell, since an app opened from the Finder starts with a PATH that leaves out Homebrew and the like.
			args: [...seatbeltArgs(trustedFolders, temporary), shell, "-lc", command],
			env: commandEnvironment(homedir(), temporary),
			cleanUp: () => removeTemporaryFolder(temporary),
		};
	}
	// Not a login shell: the home directory it would read its profile from is hidden, and PATH is the member's.
	return {
		file: confinement.bwrap,
		args: [...bubblewrapArgs(trustedFolders, folder, shell), shell, "-c", command],
		env: commandEnvironment(homedir(), BUBBLEWRAP_TEMPORARY_FOLDER),
		cleanUp: nothingToCleanUp,
	};
}

/**
 * Bubblewrap's arguments: the system read-only, the trusted folders
 * read-write, an empty home directory apart from git's settings, the folders
 * on PATH under it and the shell's own folder, a private /tmp, and processes,
 * IPC and a session of its own, so a command can't type into the terminal
 * that started the app. The network is shared. The root is never bound, so
 * nothing outside these is there at all.
 */
function bubblewrapArgs(
	trustedFolders: readonly string[],
	folder: string,
	shell: string,
): string[] {
	const home = homedir();
	const realHome = realPath(home) ?? home;
	const homeReadOnly = [
		...HOME_READ_ONLY.map((path) => join(home, path)),
		...pathFoldersUnder(home),
		...shellFolder(shell),
	].flatMap((path) => implicitMount(path, home, realHome));
	const emptyHome = isRoot(home) ? [] : ["--tmpfs", home];
	return [
		"--die-with-parent",
		"--new-session",
		"--unshare-pid",
		"--unshare-ipc",
		"--unshare-uts",
		"--unshare-cgroup-try",
		"--proc",
		"/proc",
		"--dev",
		"/dev",
		"--tmpfs",
		BUBBLEWRAP_TEMPORARY_FOLDER,
		...SYSTEM_PATHS.flatMap((path) => ["--ro-bind-try", path, path]),
		...emptyHome,
		...homeReadOnly.flatMap(({ source, destination }) => ["--ro-bind-try", source, destination]),
		...trustedFolders.flatMap((path) => ["--bind", path, path]),
		"--chdir",
		folder,
		"--",
	];
}

/** The Seatbelt program's arguments: everything may be read, and only the trusted folders, the command's temporary folder, /tmp and terminals written. */
function seatbeltArgs(trustedFolders: readonly string[], temporary: string): string[] {
	const writable = [...MACOS_WRITABLE_SUBPATHS, temporary, ...trustedFolders];
	// Paths go in as parameters, so none needs quoting inside the profile.
	const parameters = writable.flatMap((path, index) => ["-D", `WRITABLE_${index}=${path}`]);
	const subpaths = writable.map((_path, index) => `(subpath (param "WRITABLE_${index}"))`);
	const files = MACOS_WRITABLE_FILES.map((path) => `(literal "${path}")`);
	const profile = [
		"(version 1)",
		"(allow default)",
		"(deny file-write*)",
		`(allow file-write* ${[...subpaths, ...files, '(regex #"^/dev/ttys[0-9]+$")'].join(" ")})`,
	].join("\n");
	return ["-p", profile, ...parameters];
}

/** The app's environment cut down to {@link PASSED_ENVIRONMENT} and the locale, with the command's own HOME and TMPDIR. */
function commandEnvironment(home: string, temporary: string): NodeJS.ProcessEnv {
	return { ...passedEnvironment(PASSED_ENVIRONMENT), HOME: home, TMPDIR: temporary };
}

/** The app's variables named in `names`, compared without case as Windows does, and the locale's `LC_*`. */
function passedEnvironment(names: readonly string[]): NodeJS.ProcessEnv {
	const passed = new Set(names.map((name) => name.toUpperCase()));
	return Object.fromEntries(
		Object.entries(process.env).filter(
			([name, value]) =>
				value !== undefined && (passed.has(name.toUpperCase()) || name.startsWith("LC_")),
		),
	);
}

function memberShell(): string {
	return process.env.SHELL || userInfo().shell || "/bin/sh";
}

/** The absolute folders on PATH under `home`, such as `~/.local/bin` or `~/.nix-profile/bin`. */
function pathFoldersUnder(home: string): string[] {
	return pathFolders()
		.map((folder) => resolve(folder))
		.filter((folder) => isInside(home, folder));
}

/**
 * A read-only bind the app adds itself, of `path` at `path`, unless where it
 * comes from or where it goes is the root, the home directory or a folder
 * holding it, which would show the whole home directory, or more, over the
 * empty one. Where it comes from is compared by its real path, so neither a
 * trailing slash nor a symlink can name the home directory another way.
 */
function implicitMount(
	path: string,
	home: string,
	realHome: string,
): { source: string; destination: string }[] {
	const destination = resolve(path);
	const source = realPath(destination);
	if (source === undefined) return [];
	const exposesHome = (mounted: string, ofHome: string) =>
		isRoot(mounted) || isInside(mounted, ofHome);
	if (exposesHome(destination, home) || exposesHome(source, realHome)) return [];
	return [{ source, destination }];
}

/** The folder the shell's program is in, when it isn't already inside a mounted system path. */
function shellFolder(shell: string): string[] {
	try {
		const folder = dirname(realpathSync(shell));
		return SYSTEM_PATHS.some((system) => isInside(system, folder)) ? [] : [folder];
	} catch {
		return [];
	}
}

function realTemporaryFolder(): string {
	return realPath(tmpdir()) ?? tmpdir();
}

/** `path`'s real path, or nothing when it can't be followed, such as when it doesn't exist. */
function realPath(path: string): string | undefined {
	try {
		return realpathSync(path);
	} catch {
		return undefined;
	}
}

/**
 * Deletes a command's temporary folder. A command may have left folders in it
 * it can't be listed or deleted from, so a failure is tried once more after
 * giving the member back their access to everything in it; a second failure
 * is logged, not thrown.
 */
async function removeTemporaryFolder(folder: string): Promise<void> {
	try {
		await rm(folder, { recursive: true, force: true });
		return;
	} catch {}
	try {
		await restoreOwnerAccess(folder);
		await rm(folder, { recursive: true, force: true });
	} catch (error) {
		console.warn(`Couldn't delete a command's temporary folder, ${folder}:`, error);
	}
}

/** Gives the owner read, write and search access to `folder` and every folder in it, following no symlinks. */
async function restoreOwnerAccess(folder: string): Promise<void> {
	await chmod(folder, OWNER_FULL_ACCESS).catch(() => {});
	const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
	for (const entry of entries) {
		if (entry.isDirectory()) await restoreOwnerAccess(join(folder, entry.name));
	}
}

/**
 * `bwrap` by its real path: from the system's folders, or else from one of
 * PATH's absolute folders only when the member couldn't have put it there,
 * since a program in a folder a command can write to could run everything
 * unconfined.
 */
function findBubblewrap(trustedFolders: readonly string[]): string | undefined {
	const outsideTrusted = (program: string, folder: string) => {
		const realFolder = realPath(folder) ?? folder;
		return !trustedFolders.some(
			(trusted) => isInside(trusted, program) || isInside(trusted, realFolder),
		);
	};
	for (const folder of SYSTEM_PROGRAM_FOLDERS) {
		const program = executable(join(folder, "bwrap"));
		if (program && outsideTrusted(program, folder)) return program;
	}
	for (const folder of pathFolders()) {
		const program = executable(join(folder, "bwrap"));
		if (program && outsideTrusted(program, folder) && isSystemOwned(program)) return program;
	}
	return undefined;
}

/** `path`'s real path, when it is an executable file. */
function executable(path: string): string | undefined {
	try {
		const program = realpathSync(path);
		accessSync(program, constants.X_OK);
		return statSync(program).isFile() ? program : undefined;
	} catch {
		return undefined;
	}
}

/** Whether `program` and every folder holding it are owned by root and can't be written by the member. */
function isSystemOwned(program: string): boolean {
	for (let path = program; ; path = dirname(path)) {
		if (!isOwnedByRoot(path) || isWritable(path)) return false;
		if (isRoot(path)) return true;
	}
}

function isOwnedByRoot(path: string): boolean {
	try {
		return statSync(path).uid === ROOT_USER_ID;
	} catch {
		return false;
	}
}

function isWritable(path: string): boolean {
	try {
		accessSync(path, constants.W_OK);
		return true;
	} catch {
		return false;
	}
}

/** PATH's folders that are absolute; a relative one names a different folder in each working folder. */
function pathFolders(): string[] {
	return (process.env.PATH ?? "").split(delimiter).filter((folder) => isAbsolute(folder));
}

function isRoot(path: string): boolean {
	return parse(path).root === path;
}

/** Keeps the first {@link MAX_OUTPUT_BYTES} of `stream` and counts the rest, reading it all so the program never blocks on a full pipe. */
function capture(stream: NodeJS.ReadableStream): () => CapturedOutput {
	const kept: Buffer[] = [];
	let keptBytes = 0;
	let totalBytes = 0;
	stream.on("data", (chunk: Buffer) => {
		totalBytes += chunk.byteLength;
		if (keptBytes >= MAX_OUTPUT_BYTES) return;
		const piece = chunk.subarray(0, MAX_OUTPUT_BYTES - keptBytes);
		kept.push(piece);
		keptBytes += piece.byteLength;
	});
	return () => ({ text: Buffer.concat(kept).toString("utf8"), totalBytes });
}

function killTree(child: ChildProcess): void {
	if (child.pid === undefined) return;
	if (process.platform === "win32") {
		spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true });
		return;
	}
	try {
		// The negative pid names the process group the command was started in.
		process.kill(-child.pid, "SIGKILL");
	} catch {
		// Already gone.
	}
}
