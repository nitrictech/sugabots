import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { expect, test, vi } from "vitest";
import { runConfinedCommand } from "./confined-commands.ts";

vi.mock("node:child_process", async (original) => {
	const childProcess = await original<typeof import("node:child_process")>();
	return { ...childProcess, spawn: vi.fn(childProcess.spawn) };
});
vi.mock("node:fs", async (original) => {
	const fs = await original<typeof import("node:fs")>();
	return { ...fs, realpathSync: vi.fn(fs.realpathSync) };
});

test.runIf(process.platform === "linux")(
	"mounts trusted folders read-write and skips implicit mounts that expose the whole home folder",
	async () => {
		const temporary = await realpath(await mkdtemp(join(tmpdir(), "sugabots-confined-command-")));
		try {
			const home = join(temporary, "home");
			const trusted = join(home, "trusted");
			const executables = join(home, "bin");
			const shellFolder = join(home, "shell");
			const shell = join(shellFolder, "sh");
			const homeLink = join(home, "whole-home");
			const gitConfig = join(home, ".gitconfig");
			for (const folder of [trusted, executables, shellFolder]) {
				await mkdir(folder, { recursive: true });
			}
			await writeFile(shell, "");
			await writeFile(gitConfig, "");
			await symlink(home, homeLink);
			vi.stubEnv("HOME", home);
			vi.stubEnv("SHELL", shell);
			vi.stubEnv("PATH", [executables, homeLink, home].join(delimiter));

			// Exercise the real command preparation without depending on bubblewrap or kernel namespaces.
			const fs = await vi.importActual<typeof import("node:fs")>("node:fs");
			const node = fs.realpathSync(process.execPath);
			vi.mocked(realpathSync).mockImplementation((path) =>
				path === "/usr/bin/bwrap" ? node : fs.realpathSync(path),
			);
			const childProcess =
				await vi.importActual<typeof import("node:child_process")>("node:child_process");
			vi.mocked(spawn).mockImplementationOnce(() =>
				childProcess.spawn(process.execPath, ["-e", ""], {
					stdio: ["ignore", "pipe", "pipe"],
					detached: true,
				}),
			);

			const command = "pwd";
			const result = await runConfinedCommand({
				command,
				folder: trusted,
				trustedFolders: [trusted],
				timeoutMs: 5_000,
				signal: new AbortController().signal,
			});
			expect(result).toMatchObject({ ok: true, ending: { kind: "exited", exitCode: 0 } });
			const [program, args] = vi.mocked(spawn).mock.calls[0] ?? [];
			expect(program).toBe(node);
			expect(args?.slice(-6)).toEqual(["--chdir", trusted, "--", shell, "-c", command]);
			const mounts = args?.flatMap((arg, index) =>
				arg === "--ro-bind-try" || arg === "--bind" ? [args.slice(index, index + 3)] : [],
			);
			expect(mounts).toContainEqual(["--ro-bind-try", "/usr", "/usr"]);
			expect(mounts).toContainEqual(["--ro-bind-try", gitConfig, gitConfig]);
			expect(mounts).toContainEqual(["--ro-bind-try", executables, executables]);
			expect(mounts).toContainEqual(["--ro-bind-try", shellFolder, shellFolder]);
			expect(mounts?.filter(([flag]) => flag === "--bind")).toEqual([["--bind", trusted, trusted]]);
			expect(
				mounts?.some(([, source, destination]) => source === home || destination === homeLink),
			).toBe(false);
			expect(args).not.toContain("--unshare-net");
		} finally {
			vi.unstubAllEnvs();
			vi.resetAllMocks();
			await rm(temporary, { recursive: true, force: true });
		}
	},
);
