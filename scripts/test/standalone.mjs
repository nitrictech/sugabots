import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import workerd from "workerd";

const root = resolve(import.meta.dirname, "../..");

export async function port() {
	const listener = createServer();
	listener.listen(0, "127.0.0.1");
	await once(listener, "listening");
	const { port } = listener.address();
	await new Promise((resolve, reject) =>
		listener.close((error) => (error ? reject(error) : resolve())),
	);
	return port;
}

export async function standalone({
	meter = false,
	signupMode = "open",
	batchSessions = false,
} = {}) {
	await mkdir(join(root, ".temp"), { recursive: true });
	const directory = await mkdtemp(join(root, ".temp/standalone-"));
	let config = "docker/workerd/config.capnp";
	if (meter) {
		// Both directories sit two levels below the root, so all other
		// embeds keep their original paths.
		let source = await readFile(join(root, config), "utf8");
		if (batchSessions) {
			const binding = '(name = "DISK", service = "files")';
			assert.ok(source.includes(binding));
			source = source.replace(binding, `${binding}, (name = "BATCH_SESSIONS", text = "true")`);
		}
		const app = '(name = "worker.js", esModule = embed "../../dist/worker.js")';
		const gateway = '(name = "gateway.js", esModule = embed "../../dist/gateway.js")';
		assert.ok(source.includes(app) && source.includes(gateway));
		// The production gateway refuses unknown routes. This local gateway
		// answers /api/__meter with each object's counters and forwards the
		// rest unchanged. The caller names the workspaces to read.
		const meterGateway = `import gateway from "./gateway.js";
export default {
	async fetch(request, env, ctx) {
		const url = new URL(request.url);
		if (url.pathname !== "/api/__meter") return gateway.fetch(request, env, ctx);
		const ids = url.searchParams.getAll("workspace");
		const [directory, ...workspaces] = await Promise.all([
			env.SERVER.getByName("sugabots").meter(),
			...ids.map((id) => env.WORKSPACES.getByName(id).meter()),
		]);
		return Response.json({ directory, workspaces: Object.fromEntries(ids.map((id, i) => [id, workspaces[i]])) });
	},
};`;
		config = join(directory, "meter.capnp");
		await writeFile(
			config,
			source
				.replace(
					app,
					'(name = "scripts/test/meter.mjs", esModule = embed "../../scripts/test/meter.mjs"), (name = "dist/worker.js", esModule = embed "../../dist/worker.js")',
				)
				.replace(
					gateway,
					`(name = "meter-gateway.js", esModule = ${JSON.stringify(meterGateway)}), ${gateway}`,
				),
		);
	}
	const address = `127.0.0.1:${await port()}`;
	const origin = `http://${address}`;
	const env = {
		NODE_ENV: "production",
		PUBLIC_URL: origin,
		CONTENT_ORIGIN: "http://pages.example.test",
		SIGNUP_MODE: signupMode,
		EMAIL_TRANSACTIONAL_FROM: "Sugabots <sugabots@localhost>",
		BETTER_AUTH_SECRET: randomBytes(32).toString("base64"),
		SECRETS_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
		// A local HTTP fixture stands in for the external model provider.
		ALLOW_UNSAFE_WORKSPACE_URLS: "true",
	};
	let child;
	let errors = "";
	let verification;
	async function stop(signal = "SIGTERM") {
		if (!child || child.exitCode !== null || child.signalCode !== null) return;
		const closed = once(child, "close");
		child.kill(signal);
		const timer = setTimeout(() => child.kill("SIGKILL"), 5_000);
		try {
			await closed;
		} finally {
			clearTimeout(timer);
		}
	}
	async function start(volume = directory, { interruptDelivery = false, reopen = false } = {}) {
		let entry = config;
		if (reopen) env.SUGABOTS_BOOT_ID = randomBytes(16).toString("hex");
		else delete env.SUGABOTS_BOOT_ID;
		if (interruptDelivery) {
			assert.ok(!meter);
			const source = await readFile(join(root, config), "utf8");
			const app = '(name = "worker.js", esModule = embed "../../dist/worker.js")';
			assert.ok(source.includes(app));
			entry = join(directory, "interrupted.capnp");
			await writeFile(
				entry,
				source.replace(
					app,
					'(name = "scripts/test/delivery-worker.mjs", esModule = embed "../../scripts/test/delivery-worker.mjs"), (name = "dist/worker.js", esModule = embed "../../dist/worker.js")',
				),
			);
		}
		for (const name of ["state", "files"]) await mkdir(join(volume, name), { recursive: true });
		child = spawn(
			workerd.default,
			[
				"serve",
				entry,
				"--socket-addr",
				`http=${address}`,
				"--control-fd",
				"3",
				"--directory-path",
				`state=${join(volume, "state")}`,
				"--directory-path",
				`files=${join(volume, "files")}`,
			],
			{ cwd: root, env, stdio: ["ignore", "pipe", "pipe", "pipe"] },
		);
		for (const stream of [child.stderr, child.stdout]) {
			const output = createInterface({ input: stream });
			output.on("line", (line) => {
				// The console email provider can log disposable confirmation links.
				if (line.includes("/auth/verify-email?"))
					verification = line.match(/https?:\/\/[^\s]+/)?.[0];
				if (!/token=|password=|https?:\/\//i.test(line)) errors = `${errors + line}\n`.slice(-4600);
			});
		}
		const events = createInterface({ input: child.stdio[3] });
		const deadline = AbortSignal.timeout(12_000);
		const check = await Promise.race([
			once(events, "line", { signal: deadline }).then(([line]) => JSON.parse(line)),
			once(child, "close", { signal: deadline }).then(() => {
				throw new Error("workerd failed to start");
			}),
		]);
		assert.equal(check.port, Number(new URL(origin).port));
	}
	return {
		directory,
		origin,
		start,
		stop,
		log: () => errors,
		verify: async () => {
			assert.equal(new URL(verification).origin, origin);
			const check = await fetch(verification, { redirect: "manual" });
			assert.ok([200, 302].includes(check.status));
			await check.body?.cancel();
		},
		close: async () => {
			await stop();
			await rm(directory, { recursive: true, force: true });
		},
	};
}

export async function eventually(read, ready, description, timeoutMs = 15_000) {
	const until = Date.now() + timeoutMs;
	do {
		const item = await read();
		if (ready(item)) return item;
		await delay(50);
	} while (Date.now() < until);
	throw new Error(`Timed out waiting for ${description}`);
}
