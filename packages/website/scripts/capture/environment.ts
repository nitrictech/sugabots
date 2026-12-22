import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * The landing page captures use a disposable workerd process. It serves
 * the web build and the API, with its own SQLite database and files.
 */

export const REPO = new URL("../../../../", import.meta.url).pathname;

/** The showcase's owner, whom every capture signs in as. */
export const OWNER = { email: "anita@fieldnote.test", password: "showcase" };

export interface Environment {
	/** Where the browser opens the app. */
	appUrl: string;
	/** What the stage and seed scripts run with, to reach the same database. */
	env: NodeJS.ProcessEnv;
	stop(): Promise<void>;
}

export async function start(): Promise<Environment> {
	const port = await freePort();
	const appUrl = `http://127.0.0.1:${port}`;
	const temporary = mkdtempSync(join(tmpdir(), "sugabots-capture-"));
	const data = join(temporary, "data");
	const webBuild = join(temporary, "web");
	const env: NodeJS.ProcessEnv = {
		PATH: process.env.PATH,
		HOME: temporary,
		NODE_ENV: "development",
		PORT: String(port),
		PUBLIC_URL: appUrl,
		SUGABOTS_DATA_DIR: data,
		SUGABOTS_WEB_DIR: webBuild,
	};
	let server: ChildProcess | undefined;
	const stop = async () => {
		if (server && server.exitCode === null && server.signalCode === null) {
			const closed = once(server, "close");
			server.kill();
			await closed;
		}
		rmSync(temporary, { recursive: true, force: true });
	};
	try {
		step("Building the web app");
		run(join(REPO, "packages/web/node_modules/.bin/vite"), ["build", "--outDir", webBuild], {
			cwd: join(REPO, "packages/web"),
			env: { ...env, PORT: undefined },
			quiet: true,
		});

		step("Starting Sugabots");
		server = spawn("node", ["scripts/serve.mjs", "--development"], {
			cwd: REPO,
			env,
			stdio: ["ignore", "ignore", "inherit"],
		});
		await waitFor(async () => {
			if (server?.exitCode != null || server?.signalCode != null)
				throw new Error("The capture server stopped");
			return (
				existsSync(join(data, "commands.json")) &&
				(await fetch(`${appUrl}/api/me`).catch(() => undefined))?.status === 401
			);
		}, "the app");

		step("Seeding the showcase");
		run("node", ["scripts/demo.mjs", "showcase"], { env });
		run("node", ["scripts/demo.mjs", "stage", "sign-in-connectors"], { env });
		return { appUrl, env, stop };
	} catch (error) {
		await stop();
		throw error;
	}
}

export function step(what: string) {
	console.log(`· ${what}`);
}

function run(
	command: string,
	args: string[],
	options: { cwd?: string; env?: NodeJS.ProcessEnv; quiet?: boolean } = {},
) {
	return execFileSync(command, args, {
		cwd: options.cwd ?? REPO,
		env: options.env ?? process.env,
		stdio: options.quiet ? "ignore" : ["ignore", "ignore", "inherit"],
	});
}

export function freePort(): Promise<number> {
	return new Promise((resolve, reject) => {
		const server = createServer();
		server.listen(0, "127.0.0.1", () => {
			const address = server.address();
			server.close(() =>
				typeof address === "object" && address
					? resolve(address.port)
					: reject(new Error("No port")),
			);
		});
	});
}

const WAIT_MILLISECONDS = 60_000;
const POLL_MILLISECONDS = 500;

async function waitFor(ready: () => boolean | Promise<boolean>, what: string) {
	const until = Date.now() + WAIT_MILLISECONDS;
	while (Date.now() < until) {
		if (await ready()) return;
		await new Promise((resolve) => setTimeout(resolve, POLL_MILLISECONDS));
	}
	throw new Error(`${what} didn't start within a minute`);
}
