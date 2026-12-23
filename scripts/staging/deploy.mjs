import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";

const root = resolve(import.meta.dirname, "../..");
const args = process.argv.slice(2);
assert.ok(
	args.length === 0 || (args.length === 1 && args[0] === "--publish"),
	"Expected only --publish or no arguments for a dry run",
);
const publish = args.includes("--publish");
const account = process.env.CLOUDFLARE_ACCOUNT_ID;
const domain = process.env.STAGE_SUBDOMAIN;
assert.match(account ?? "", /^[a-f0-9]{32}$/);
assert.match(domain ?? "", /^[a-z0-9-]+$/);
const state = join(homedir(), ".local/state/sugabots", domain);
await mkdir(state, { recursive: true, mode: 0o700 });
const json = async (file) => JSON.parse(await readFile(file, "utf8"));
const save = (path, data) =>
	writeFile(path, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600, flag: "wx" });
const secret = () => randomBytes(32).toString("base64url");
const file = join(state, "target.json");
let target;
try {
	target = await json(file);
} catch (e) {
	if (e.code !== "ENOENT") throw e;
	const name = `sugabots-stage-${randomBytes(5).toString("hex")}`;
	target = { name, account, origin: `https://${name}.${domain}.workers.dev` };
	await save(join(state, "app.json"), {
		BETTER_AUTH_SECRET: secret(),
		SECRETS_ENCRYPTION_KEY: secret(),
	});
	await save(join(state, "gateway.json"), { STAGE_PASSWORD: secret(), MODEL_KEY: secret() });
	await save(file, target);
}
const { name, origin } = target;
assert.equal(account, target.account);
assert.match(name, /^sugabots-stage-[0-9a-f]{10}$/);
assert.equal(origin, `https://${name}.${domain}.workers.dev`);
const bucket = `${name}-files`;
const wrangler = (...args) =>
	execFileSync(join(root, "node_modules/.bin/wrangler"), args, {
		cwd: root,
		env: {
			...process.env,
			CI: "true",
			WRANGLER_SEND_METRICS: "false",
			WRANGLER_HIDE_BANNER: "true",
		},
		stdio: "inherit",
	});
await mkdir(join(root, ".temp"), { recursive: true });
const dir = await mkdtemp(join(root, ".temp/stage-"));
try {
	const configs = [];
	for (const part of ["renderer", "app", "gateway"]) {
		const base = await json(join(root, "cloudflare", `${part}.jsonc`));
		delete base.$schema;
		delete base.routes;
		base.name = part === "gateway" ? name : `${name}-${part}`;
		base.main = resolve(root, "cloudflare", base.main);
		base.account_id = account;
		base.workers_dev = part === "gateway";
		base.preview_urls = false;
		base.observability = { enabled: false };
		if (part === "app") {
			base.vars.PUBLIC_URL = origin;
			base.vars.SIGNUP_MODE = "open";
			base.services[0].service = `${name}-renderer`;
			base.r2_buckets[0].bucket_name = bucket;
		}
		if (part === "gateway") {
			base.main = join(dir, "gate.mjs");
			await build({
				entryPoints: [join(import.meta.dirname, "gateway.mjs")],
				bundle: true,
				format: "esm",
				platform: "node",
				external: ["cloudflare:*"],
				outfile: base.main,
			});
			base.vars.PUBLIC_URL = origin;
			base.secrets = { required: ["STAGE_PASSWORD", "MODEL_KEY"] };
			for (const binding of base.durable_objects.bindings) binding.script_name = `${name}-app`;
			base.assets.directory = resolve(root, "cloudflare", base.assets.directory);
			base.assets.run_worker_first = true;
			base.assets.binding = "ASSETS";
		}
		const path = join(dir, `${part}.json`);
		await save(path, base);
		const options = ["deploy", "--config", path];
		if (base.secrets) options.push("--secrets-file", join(state, `${part}.json`));
		wrangler(...options, "--dry-run");
		configs.push(options);
	}
	console.log({ origin, bucket, state });
	if (publish) {
		// Never adopt an existing bucket from another installation.
		const receipt = join(state, "bucket.json");
		try {
			assert.equal(await json(receipt), bucket);
		} catch (e) {
			if (e.code !== "ENOENT") throw e;
			wrangler("r2", "bucket", "create", bucket);
			await save(receipt, bucket);
		}
		for (const config of configs) wrangler(...config, "--strict");
	}
} finally {
	await rm(dir, { recursive: true, force: true });
}
