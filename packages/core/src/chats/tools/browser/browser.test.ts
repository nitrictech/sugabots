import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Cache, Effect } from "effect";
import { expect, it } from "vitest";
import { Computers } from "../../../computers/computers.ts";
import { effectRunner } from "../../../database/database.ts";
import { placeOf } from "../computer/tools.ts";
import {
	browserSession,
	type CachedBrowserSession,
	DesktopUnavailable,
	startDesktop,
} from "./browser.ts";

/** A computer that runs commands with bash, with `/workspace` at `workspace`. */
function localComputer(workspace: string): Computers.Computer {
	const unused = () => Effect.die("Desktop opening only runs commands");
	return {
		id: Computers.ComputerId("desktop-test"),
		exec: (command) =>
			Effect.sync(() => {
				const desktop = `sugabots-desktop() { printf 'viewer=5900 watch=5901 password=control watch-password=watch\\n'; }`;
				const ran = spawnSync(
					"bash",
					["-c", `${desktop}\n${command.replaceAll("/workspace", workspace)}`],
					{
						encoding: "utf8",
					},
				);
				if (ran.error) throw ran.error;
				return {
					exitCode: ran.status,
					stdout: { text: ran.stdout, truncated: false },
					stderr: { text: ran.stderr, truncated: false },
				};
			}),
		readFile: unused,
		writeFile: unused,
		downloadFile: unused,
		uploadFile: unused,
		endpoint: unused,
		setNetwork: unused,
	};
}

const desktopTest = (test: (workspace: string) => Promise<void>) => async () => {
	const workspace = await mkdtemp(join(tmpdir(), "desktop-work-"));
	try {
		await test(workspace);
	} finally {
		await rm(workspace, { recursive: true, force: true });
	}
};

const bot = { botId: "planner", chatId: "trip", color: "green" } as const;

it(
	"makes the chat's folder and the bot's home before opening a desktop, keeping their files",
	desktopTest(async (workspace) => {
		const computer = localComputer(workspace);
		await Effect.runPromise(startDesktop(computer, placeOf(bot), bot));
		expect((await stat(join(workspace, "chats/trip"))).isDirectory()).toBe(true);
		expect((await stat(join(workspace, "bots/planner"))).isDirectory()).toBe(true);

		await writeFile(join(workspace, "chats/trip/plan.md"), "current plan");
		await writeFile(join(workspace, "bots/planner/.profile"), "current profile");
		await Effect.runPromise(startDesktop(computer, placeOf(bot), bot));
		expect(await readFile(join(workspace, "chats/trip/plan.md"), "utf8")).toBe("current plan");
		expect(await readFile(join(workspace, "bots/planner/.profile"), "utf8")).toBe(
			"current profile",
		);
	}),
);

it.each(["chats/trip", "bots/planner"])(
	"refuses to open a desktop when %s is a symbolic link",
	(linked) =>
		desktopTest(async (workspace) => {
			const elsewhere = join(workspace, "elsewhere");
			await mkdir(elsewhere);
			await mkdir(dirname(join(workspace, linked)), { recursive: true });
			await symlink(elsewhere, join(workspace, linked));
			const opening = Effect.runPromise(
				Effect.flip(startDesktop(localComputer(workspace), placeOf(bot), bot)),
			);
			expect(await opening).toBeInstanceOf(DesktopUnavailable);
			expect(await readdir(elsewhere)).toEqual([]);
		})(),
);

it.each(["step closes", "termination times out"])(
	"aborts a stalled session DELETE when the %s",
	async (ending) => {
		const bot = {
			botId: "planner",
			chatId: "trip",
			color: "green",
			naturalBrowsing: false,
		} as const;
		const sessions = await Effect.runPromise(
			Cache.make({
				capacity: 1,
				lookup: (_key: string): Effect.Effect<CachedBrowserSession | undefined> => Effect.undefined,
			}),
		);
		const browser = browserSession(
			effectRunner({ runPromiseExit: Effect.runPromiseExit }),
			placeOf(bot),
			bot,
			"provider",
			sessions,
		);
		const deleting = Promise.withResolvers<AbortSignal>();
		const deleted = Promise.withResolvers<Response>();
		const fetchMcp: typeof fetch = async (url, init) => {
			const request = new Request(url, init);
			if (request.method === "DELETE") {
				deleting.resolve(request.signal);
				request.signal.addEventListener("abort", () => deleted.reject(request.signal.reason), {
					once: true,
				});
				return deleted.promise;
			}
			if (request.method !== "POST") return new Response(null, { status: 405 });
			const { id, method, params } = (await request.json()) as {
				id?: number;
				method: string;
				params?: { protocolVersion?: string };
			};
			if (method === "notifications/initialized") return new Response(null, { status: 202 });
			const result =
				method === "initialize"
					? {
							protocolVersion: params?.protocolVersion,
							capabilities: { tools: {} },
							serverInfo: { name: "browser-test", version: "1" },
						}
					: { content: [{ type: "text", text: "Closed browser" }] };
			return Response.json(
				{ jsonrpc: "2.0", id, result },
				{ headers: { "mcp-session-id": "browser-session" } },
			);
		};
		const unused = () => Effect.die("Closing the browser only runs commands and makes requests");
		const computer: Computers.Computer = {
			id: Computers.ComputerId("browser-test"),
			exec: () =>
				Effect.succeed({
					exitCode: 0,
					stdout: {
						text: "viewer=5900 watch=5901 browser=9222 password=control watch-password=watch",
						truncated: false,
					},
					stderr: { text: "", truncated: false },
				}),
			endpoint: () =>
				Effect.succeed({ url: "http://computer.example", headers: {}, fetch: fetchMcp }),
			readFile: unused,
			writeFile: unused,
			downloadFile: unused,
			uploadFile: unused,
			setNetwork: unused,
		};
		const closing = browser.call(computer, "browser_close", {}, undefined);
		try {
			const signal = await deleting.promise;
			if (ending === "step closes") await browser.close();
			else {
				const deadline = AbortSignal.timeout(3_000);
				await Promise.race([
					closing,
					new Promise((_, reject) =>
						deadline.addEventListener("abort", () => reject(deadline.reason), { once: true }),
					),
				]);
			}
			expect(signal.aborted).toBe(true);
		} finally {
			deleted.resolve(new Response(null, { status: 204 }));
			await closing;
			await browser.close();
		}
	},
);
