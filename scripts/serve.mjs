// Node builds and supervises the development process. All application code
// runs inside workerd, on the same services and storage as the Docker image.
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import workerd from "workerd";

const root = resolve(import.meta.dirname, "..");
const development = process.argv.includes("--development");
if (development && process.env.NODE_ENV === "production")
	throw new Error("Demo commands cannot be enabled in production");
const port = Number(process.env.PORT || 3000);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid PORT");
const data = resolve(
	root,
	process.env.SUGABOTS_DATA_DIR || (development ? "data/development" : "data/server"),
);
const state = join(data, "state");
const files = join(data, "files");
for (const name of [state, files, join(root, ".temp")])
	await mkdir(name, { recursive: true, mode: 0o700 });

// Apply the same partial-restore guard as the Docker entrypoint before
// opening an empty account directory or generating any installation keys.
const directory = join(state, "sugabots");
const workspaces = join(state, "workspaces");
async function hasObjects(namespace) {
	return (
		existsSync(namespace) &&
		(await readdir(namespace)).some(
			(name) => name.endsWith(".sqlite") && name !== "metadata.sqlite",
		)
	);
}
if ((await hasObjects(workspaces)) && !(await hasObjects(directory)))
	throw new Error(
		"Workspace data exists without the account directory. Restore the entire volume.",
	);

async function key(name) {
	if (process.env[name]) return process.env[name];
	const file = join(data, name);
	if (existsSync(file)) return (await readFile(file, "utf8")).trim();
	if (existsSync(directory) || existsSync(workspaces))
		throw new Error(`Restore ${name} before opening the existing database`);
	const value = randomBytes(32).toString("base64");
	await writeFile(file, `${value}\n`, { mode: 0o600, flag: "wx" });
	return value;
}
const env = {
	...process.env,
	SUGABOTS_BOOT_ID: randomBytes(16).toString("hex"),
	NODE_ENV: development ? "development" : "production",
	PUBLIC_URL:
		process.env.PUBLIC_URL ||
		(process.env.PORTLESS_URL ? "https://sugabots.localhost" : `http://localhost:${port}`),
	BETTER_AUTH_SECRET: await key("BETTER_AUTH_SECRET"),
	SECRETS_ENCRYPTION_KEY: await key("SECRETS_ENCRYPTION_KEY"),
};
if (!env.EMAIL_TRANSACTIONAL_FROM && (!env.EMAIL_PROVIDER || env.EMAIL_PROVIDER === "console"))
	env.EMAIL_TRANSACTIONAL_FROM = "Sugabots <sugabots@localhost>";

const base = join(root, "docker/workerd/config.capnp");
const scratch = development ? await mkdtemp(join(root, ".temp/development-")) : undefined;
const commandFile = join(data, "commands.json");
let child;
let stopping = false;
function stop() {
	stopping = true;
	if (child && child.exitCode === null && child.signalCode === null) child.kill();
}
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
try {
	let config = base;
	let web = resolve(root, env.SUGABOTS_WEB_DIR || "packages/web/dist");
	if (scratch) {
		const { buildWorker } = await import("./build-worker.mjs");
		await buildWorker(scratch, { development: true });
		execFileSync(
			process.execPath,
			["packages/core/scripts/exports/build.mjs", join(scratch, "renderer")],
			{ cwd: root, stdio: "inherit" },
		);
		if (!existsSync(web)) {
			web = join(scratch, "web");
			await mkdir(web);
		}
		// Vite's same-origin proxy sends the API's own Host to Portless.
		env.GATEWAY_URL = env.PORTLESS_URL || env.PUBLIC_URL;
		env.DEMO_KEY = randomBytes(32).toString("hex");
		const source = (await readFile(base, "utf8"))
			.replaceAll("../../dist/", "")
			.replace('fromEnvironment = "PUBLIC_URL"', 'fromEnvironment = "GATEWAY_URL"')
			.replace(
				'(name = "DISK",',
				'(name = "DEMO_KEY", fromEnvironment = "DEMO_KEY"), (name = "DISK",',
			)
			.replace(
				"sockets = [",
				'sockets = [(name = "commands", address = "127.0.0.1:0", http = (), service = "app"),',
			);
		config = join(scratch, "config.capnp");
		await writeFile(config, source);
	}
	if (!stopping) {
		const host = env.HOST || "127.0.0.1";
		child = spawn(
			workerd.default,
			[
				"serve",
				config,
				"--socket-addr",
				`http=${host}:${port}`,
				"--control-fd",
				"3",
				"--directory-path",
				`state=${state}`,
				"--directory-path",
				`files=${files}`,
				"--directory-path",
				`web=${web}`,
			],
			{ cwd: root, env, stdio: ["ignore", "inherit", "inherit", "pipe"] },
		);
		const closed = once(child, "close");
		for await (const line of createInterface({ input: child.stdio[3] })) {
			const socket = JSON.parse(line);
			if (development && socket.socket === "commands") {
				const pending = `${commandFile}.${process.pid}`;
				await writeFile(pending, JSON.stringify({ port: socket.port, key: env.DEMO_KEY }), {
					mode: 0o600,
					flag: "wx",
				});
				await rename(pending, commandFile);
			}
			if (socket.socket === "http") console.log(`Sugabots listening on ${env.PUBLIC_URL}`);
		}
		const [code] = await closed;
		if (!stopping && code !== 0) process.exitCode = code ?? 1;
	}
} finally {
	stop();
	if (scratch) {
		const info = await readFile(commandFile, "utf8").catch(() => "");
		if (info && JSON.parse(info).key === env.DEMO_KEY) await rm(commandFile, { force: true });
		await rm(scratch, { recursive: true, force: true });
	}
}
