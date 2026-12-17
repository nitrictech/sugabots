import { spawn } from "node:child_process";
import { lookup } from "node:dns/promises";
import { once } from "node:events";
import { mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

// Only initialize a fresh database and disk. The two workflow engines must
// never reconcile the same lanes or use another installation's journal.
const { DATABASE_URL, DATABASE_DIRECT_URL = DATABASE_URL, PORT = "3000" } = process.env;
if (!DATABASE_URL) throw new Error("DATABASE_URL is required");
const skip = process.env.SUGABOTS_SKIP_MIGRATIONS ?? "false";
if (!["true", "false"].includes(skip))
	throw new Error("SUGABOTS_SKIP_MIGRATIONS must be true or false");
const storage = "/data/workerd";
const files = await readdir(storage);
const marker = join(storage, "store-id");
const client = new pg.Client({ connectionString: DATABASE_URL });
await client.connect();
try {
	const {
		rows: [state],
	} = await client.query(`
		select to_regclass('public.workerd_store') is not null as installed,
			exists(select 1 from pg_tables where schemaname='public') as occupied
	`);
	if (state.installed) {
		const {
			rows: [store],
		} = await client.query("select id from workerd_store");
		if (!store || !files.includes("store-id") || (await readFile(marker, "utf8")) !== store.id) {
			throw new Error(
				"The workerd disk and PostgreSQL database must belong to the same installation",
			);
		}
	} else {
		if (skip === "true" || state.occupied || files.length > 0) {
			throw new Error(
				"This proof of concept needs a fresh, dedicated PostgreSQL database and empty workerd disk",
			);
		}
		await client.query(await readFile(new URL("./signals.sql", import.meta.url), "utf8"));
		const {
			rows: [store],
		} = await client.query("insert into workerd_store default values returning id");
		await writeFile(marker, store.id, { flag: "wx", mode: 0o600 });
	}
} finally {
	await client.end();
}
// Use the same Node migration entrypoint as the regular image.
if (skip === "false") await import("../../packages/core/src/database/migrate.ts");

// Only the database hosts are reachable. No external provider is needed.
const addresses = new Set();
for (const url of new Set([DATABASE_URL, DATABASE_DIRECT_URL])) {
	const { address } = await lookup(new URL(url).hostname, { family: 4 });
	addresses.add(`${address}/32`);
}
const bindings = [
	"DATABASE_URL",
	"DATABASE_DIRECT_URL",
	"DATABASE_POOL_SIZE",
	"BETTER_AUTH_SECRET",
	"SECRETS_ENCRYPTION_KEY",
	"CREDENTIALS_ENCRYPTION_KEY",
	"NODE_ENV",
	"PORT",
	"PUBLIC_URL",
	"EMAIL_TRANSACTIONAL_FROM",
	"WEB_APP_URL",
	"CONTENT_ORIGIN",
	"SUGABOTS_VERSION",
	"SUGABOTS_COMMIT",
]
	.filter((name) => process.env[name] !== undefined)
	.map((name) => `(name = "${name}", text = ${JSON.stringify(process.env[name])})`);

const config = `using Workerd = import "/workerd/workerd.capnp";
const app :Workerd.Config = (
	services = [
		(name = "internet", network = (allow = ${JSON.stringify([...addresses])})),
		(name = "store", disk = (writable = true)),
		(name = "sugabots", worker = (
			compatibilityDate = "2026-12-01",
			modules = [(name = "worker.mjs", esModule = embed "worker.mjs")],
			durableObjectNamespaces = [
				(className = "ClusterWorkflow", uniqueKey = "sugabots-turn", enableSql = true),
				(className = "Delivery", uniqueKey = "sugabots-delivery", enableSql = true)
			],
			durableObjectStorage = (localDisk = "store"),
			bindings = [
				(name = "WORKFLOWS", durableObjectNamespace = "ClusterWorkflow"),
				(name = "DELIVERY", durableObjectNamespace = "Delivery"),
				${bindings.join(",\n")}
			]
		))
	],
	sockets = [(name = "http", http = (), service = "sugabots")]
);`;

// Pass only these bindings, in a private temporary directory. Remove the
// plaintext configuration as soon as workerd has opened its socket.
const directory = await mkdtemp(join(tmpdir(), "sugabots-"));
let exited;
try {
	const path = join(directory, "app.capnp");
	await symlink(
		fileURLToPath(new URL("./worker.mjs", import.meta.url)),
		join(directory, "worker.mjs"),
	);
	await writeFile(path, config, { mode: 0o600 });
	const child = spawn(
		"workerd",
		["serve", "--control-fd=3", "-d", `store=${storage}`, "-s", `http=*:${PORT}`, path],
		{ stdio: ["ignore", "inherit", "inherit", "pipe"] },
	);
	for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
	exited = once(child, "exit");
	const ready = await Promise.race([
		exited.then(() => false),
		once(child.stdio[3], "data").then(() => true),
	]);
	if (ready) console.log("Sugabots workerd proof of concept listening on port", PORT);
} finally {
	await rm(directory, { recursive: true, force: true });
}
const [code] = await exited;
process.exitCode = code ?? 1;
