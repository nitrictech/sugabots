// Validate the actual deployment files, without sending them or using an account.
// Wrangler runs the production Workers with local SQLite objects and emulated R2.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { follow, memberStream } from "./test/events.mjs";
import { checkDownloads, client, createBot, createProject } from "./test/installation.mjs";
import { checkLiveEditing } from "./test/live.mjs";
import { modelProvider } from "./test/model.mjs";
import { eventually, port } from "./test/standalone.mjs";

const root = resolve(import.meta.dirname, "..");
const wrangler = join(
	dirname(createRequire(import.meta.url).resolve("wrangler/package.json")),
	"bin/wrangler.js",
);
await mkdir(join(root, ".temp"), { recursive: true });
const directory = await mkdtemp(join(root, ".temp/wrangler-"));
const options = {
	cwd: directory,
	env: {
		PATH: process.env.PATH,
		HOME: directory,
		CI: "true",
		NO_COLOR: "1",
		WRANGLER_SEND_METRICS: "false",
	},
};
const command = (...args) =>
	execFileSync(process.execPath, [wrangler, ...args], { ...options, encoding: "utf8" });
const names = ["gateway", "app", "renderer"];
async function build(name) {
	// Keep the configuration away from any developer's .env and local secrets.
	const source = join(root, "cloudflare", `${name}.jsonc`);
	const config = JSON.parse(await readFile(source, "utf8"));
	config.main = resolve(dirname(source), config.main);
	if (config.assets) config.assets.directory = resolve(dirname(source), config.assets.directory);
	const scope = join(directory, name);
	await mkdir(scope);
	const file = join(scope, "wrangler.json");
	await writeFile(file, JSON.stringify(config));
	const bundle = join(directory, `${name}.bundle`);
	const output = command("deploy", "--dry-run", "--config", file, "--outfile", bundle);
	const size = output.match(/Total Upload: ([\d.]+) KiB/);
	assert.ok(size, `${name} missing bundle size`);
	assert.ok(Number(size[1]) < 64 * 1024, `${name} exceeds the Workers uncompressed size limit`);
	const profile = command(
		"check",
		"startup",
		"--workerBundle",
		bundle,
		"--outfile",
		join(directory, `${name}.cpuprofile`),
	);
	console.log(
		name,
		`${size[1]} KiB`,
		profile.match(/Active: [\d.]+ ms/)?.[0] ?? "local startup profiled",
	);
	return { file, config };
}

async function exercise(workers) {
	const listen = await port();
	const origin = `http://127.0.0.1:${listen}`;
	const args = [
		"dev",
		"--local",
		"--ip",
		"127.0.0.1",
		"--port",
		String(listen),
		"--inspector-port",
		"0",
		"--persist-to",
		join(directory, "state"),
	];
	for (const { file, config } of workers) {
		if (config.vars?.PUBLIC_URL) config.vars.PUBLIC_URL = origin;
		// Test on the loopback origin with newly generated, disposable keys.
		delete config.routes;
		if (config.secrets) {
			await writeFile(
				join(dirname(file), ".dev.vars"),
				config.secrets.required
					.map((key) => `${key}=${randomBytes(32).toString("base64")}`)
					.join("\n"),
				{ mode: 0o600 },
			);
			config.vars.ALLOW_UNSAFE_WORKSPACE_URLS = "true";
		}
		await writeFile(file, JSON.stringify(config));
		args.push("--config", file);
	}
	const model = await modelProvider();
	const child = spawn(process.execPath, [wrangler, ...args], {
		...options,
		stdio: ["ignore", "pipe", "pipe"],
	});
	let output = "";
	for (const stream of [child.stdout, child.stderr])
		stream.on("data", (chunk) => {
			output = (output + chunk).slice(-5000);
		});
	const closed = once(child, "close");
	try {
		await eventually(
			async () => {
				if (child.exitCode !== null) throw new Error("Wrangler exited");
				try {
					const response = await fetch(`${origin}/api/health`, {
						signal: AbortSignal.timeout(2000),
					});
					await response.body?.cancel();
					return response.ok;
				} catch {
					return false;
				}
			},
			Boolean,
			"local Wrangler server",
			25_000,
		);
		const { owner, json, projectPath } = await createProject(origin, model);
		const other = await json("/workspaces", { name: "Coast", slug: "coast" }, 201);
		const listed = await json("/workspaces");
		assert.equal(listed.length, 2);
		const original = listed.find((entry) => entry.slug === "ember");
		assert.notEqual(other.id.slice(-8), original.id.slice(-8));
		assert.deepEqual(await json("/workspaces/coast/bots"), []);
		const coastalBot = await createBot(owner, "/workspaces/coast", model);
		assert.ok(coastalBot.id.endsWith(other.id.slice(-8)));
		const bots = await json("/workspaces/coast/bots");
		assert.ok(bots.some((bot) => bot.id === coastalBot.id));
		assert.ok(bots.every((bot) => bot.id.endsWith(other.id.slice(-8))));
		await json("/workspaces/coast", { name: "Coast", slug: "ember" }, 409, "PATCH");
		const { chat } = await json(
			`${projectPath}/chats`,
			{ retryKey: crypto.randomUUID(), message: "Give me a tip" },
			201,
		);
		assert.ok(chat.id.endsWith(original.id.slice(-8)));
		await json(`/chats/${chat.id.slice(0, -8)}${other.id.slice(-8)}`, undefined, 404);
		const path = `/chats/${chat.id}`;
		await eventually(
			() => json(path),
			(item) => item.messages.at(-1)?.content === "Ready for the trail.",
			"model reply",
		);
		const otherTab = client(origin);
		await otherTab.json("/auth/sign-in/email", {
			email: "rae@example.test",
			password: "disposable-test-member",
		});
		await checkLiveEditing(origin, projectPath, owner, otherTab, () =>
			otherTab.json("/auth/sign-out", {}),
		);
		const news = await memberStream(owner);
		const chatEvents = await follow(owner, path, undefined, 30_000);
		try {
			await json("/notifications/test", {}, 204);
			await eventually(
				() => news.events,
				(events) => events.some((e) => e.event.tag === "test"),
				"delivered notification",
			);
			await eventually(
				() => chatEvents.events,
				(events) => events.some((e) => e.event.type === "ready"),
				"chat stream",
			);
			await checkDownloads(owner, projectPath);
			const upload = await owner.send(`${projectPath}/uploads?name=list.txt&type=text%2Fplain`, {
				method: "POST",
				body: "Map",
				headers: { "content-type": "application/octet-stream" },
			});
			assert.equal(upload.status, 201);
			const { id } = await upload.json();
			await json(
				`${path}/messages`,
				{ retryKey: crypto.randomUUID(), message: "Check this list", attachments: [id] },
				201,
			);
			await eventually(
				() => json(path),
				(item) => item.messages.length >= 4 && item.messages.at(-1)?.status === "complete",
				"reply to attachment",
			);
			const download = await owner.send(`${path}/files/${id}`);
			assert.equal(download.status, 200);
			assert.equal(await download.text(), "Map");
			await eventually(
				() => chatEvents.events,
				(events) => events.some((e) => e.event.type === "message.completed"),
				"streamed reply",
			);
		} finally {
			await Promise.all([chatEvents.close(), news.close()]);
		}
		console.log(
			"Wrangler local Workers, Static Assets, SQLite, event streams, service bindings and emulated R2 passed",
		);
	} catch (error) {
		console.error(
			output
				.split("\n")
				.filter((line) => !/token=|secret|password|https?:\/\//i.test(line))
				.join("\n"),
		);
		throw error;
	} finally {
		if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
		await closed;
		model.close();
	}
}
try {
	const workers = [];
	for (const name of names) workers.push(await build(name));
	const [{ config: gate }, { config: app }, { config: renderer }] = workers;
	// This optional origin never has the web app's assets or API.
	const { config: content } = await build("content");
	assert.equal(content.vars.PUBLIC_URL, undefined);
	assert.equal(content.assets, undefined);
	assert.equal(gate.vars.CONTENT_ORIGIN, undefined);
	assert.notEqual(
		new URL(content.vars.CONTENT_ORIGIN).hostname,
		new URL(gate.vars.PUBLIC_URL).hostname,
	);
	assert.equal(new URL(content.vars.CONTENT_ORIGIN).host, content.routes[0].pattern);
	if (app.vars.CONTENT_ORIGIN) assert.equal(content.vars.CONTENT_ORIGIN, app.vars.CONTENT_ORIGIN);
	for (const [name, className] of [
		["SERVER", "Server"],
		["WORKSPACES", "Workspace"],
	]) {
		assert.equal(app.exports[className]?.storage, "sqlite");
		for (const entry of [app, gate, content]) {
			const binding = entry.durable_objects.bindings.find((item) => item.name === name);
			assert.equal(binding.class_name, className);
			assert.equal(binding.script_name, entry === app ? undefined : app.name);
		}
	}
	assert.equal(
		app.services.find(({ binding }) => binding === "EXPORT_RENDERER").service,
		renderer.name,
	);
	assert.equal(
		gate.vars.PUBLIC_URL,
		app.vars.PUBLIC_URL,
		"gateway and application origins must agree",
	);
	assert.equal(new URL(gate.vars.PUBLIC_URL).host, gate.routes[0].pattern);
	await exercise(workers);
} finally {
	await rm(directory, { recursive: true, force: true });
}
