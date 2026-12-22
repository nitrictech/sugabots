import { type ChildProcess, spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { buildLiveWorker, type LiveWorkerModules } from "./build.ts";

/** A disposable workerd serving the test worker, with its own empty Durable Object storage. */
export interface LiveServer {
	/** `127.0.0.1:<port>`, the host workerd listens on. */
	readonly host: string;
	/** What workerd has logged, for a failing case to show. */
	readonly log: () => string;
	readonly stop: () => Promise<void>;
}

const workerd = createRequire(import.meta.url).resolve("workerd/bin/workerd");

const STARTUP_MS = 20_000;

/** Bundles the worker, then serves it on a free port with `settings` as its string bindings. */
export async function startLiveServer(
	settings: (host: string) => Record<string, string>,
): Promise<LiveServer> {
	const directory = await mkdtemp(join(tmpdir(), "sugabots-live-"));
	const modules = await buildLiveWorker(join(directory, "dist"));
	await mkdir(join(directory, "state"));
	const host = `127.0.0.1:${await freePort()}`;
	await writeFile(join(directory, "config.capnp"), config(modules, host, settings(host)));
	const output: string[] = [];
	const child = spawn(workerd, ["serve", "--verbose", join(directory, "config.capnp")], {
		cwd: directory,
		stdio: ["ignore", "pipe", "pipe"],
	});
	child.stdout.on("data", (chunk) => output.push(String(chunk)));
	child.stderr.on("data", (chunk) => output.push(String(chunk)));
	const stop = async () => {
		await stopped(child);
		await rm(directory, { recursive: true, force: true });
	};
	try {
		await listening(host, child, () => output.join(""));
	} catch (failure) {
		await stop();
		throw failure;
	}
	return { host, log: () => output.join(""), stop };
}

function config(
	modules: LiveWorkerModules,
	host: string,
	settings: Record<string, string>,
): string {
	const quoted = (value: string) => JSON.stringify(value);
	const moduleList = [
		...modules.esModules.map(
			(name) => `(name = ${quoted(name)}, esModule = embed ${quoted(`dist/${name}`)})`,
		),
		...modules.wasm.map(
			(name) => `(name = ${quoted(name)}, wasm = embed ${quoted(`dist/${name}`)})`,
		),
	];
	const bindings = [
		`(name = "SERVER", durableObjectNamespace = (className = "Server"))`,
		...Object.entries(settings).map(
			([name, value]) => `(name = ${quoted(name)}, text = ${quoted(value)})`,
		),
	];
	return `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [
    (name = "live", worker = (
      modules = [${moduleList.join(", ")}],
      compatibilityDate = "2026-12-16",
      bindings = [${bindings.join(", ")}],
      durableObjectNamespaces = [(className = "Server", uniqueKey = "live-documents-test", enableSql = true)],
      durableObjectStorage = (localDisk = "state")
    )),
    (name = "state", disk = (path = "state", writable = true)),
  ],
  sockets = [(name = "http", address = ${quoted(host)}, http = (), service = "live")]
);
`;
}

async function freePort(): Promise<number> {
	const server = createServer();
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const address = server.address();
	await new Promise((resolve) => server.close(resolve));
	if (!address || typeof address === "string") throw new Error("No port");
	return address.port;
}

async function listening(host: string, child: ChildProcess, log: () => string) {
	const deadline = Date.now() + STARTUP_MS;
	while (Date.now() < deadline) {
		if (child.exitCode !== null) throw new Error(`workerd exited ${child.exitCode}:\n${log()}`);
		try {
			await fetch(`http://${host}/__fixtures/ping`);
			return;
		} catch {
			await delay(100);
		}
	}
	throw new Error(`workerd didn't listen within ${STARTUP_MS} ms:\n${log()}`);
}

async function stopped(child: ChildProcess) {
	if (child.exitCode !== null) return;
	const exited = new Promise((resolve) => child.once("exit", resolve));
	child.kill("SIGTERM");
	await Promise.race([exited, delay(5_000).then(() => child.kill("SIGKILL"))]);
}
