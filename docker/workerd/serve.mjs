import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lookup } from "node:dns/promises";
import { once } from "node:events";
import { mkdtemp, open, readdir, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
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
const marker = join(storage, "store-id");
// The first start writes its ID here before registering it, and renames the
// file to the marker after the registration commits.
const pendingMarker = join(storage, "store-id.pending");
const wrongInstallation =
	"The workerd disk and PostgreSQL database must belong to the same installation";
const client = new pg.Client({ connectionString: DATABASE_URL });
await client.connect();
try {
	// Serialize first starts on this database. A second launcher must see
	// whether the first committed before it can replace a pending file.
	await client.query("begin");
	await client.query("select pg_advisory_xact_lock(hashtextextended('workerd_store', 0))");
	const files = await readdir(storage);
	const onlyPending = files.length === 1 && files[0] === "store-id.pending";
	const {
		rows: [state],
	} = await client.query(`
		select to_regclass('public.workerd_store') is not null as installed,
			exists(select 1 from pg_tables where schemaname='public') as occupied,
			exists(select 1 from pg_tables where schemaname='public'
				and tablename not in ('workerd_store', 'workerd_signal')) as initialized
	`);
	if (state.installed) {
		const {
			rows: [store],
		} = await client.query("select id from workerd_store");
		// Migrations only run after the rename. Once initialized, a missing
		// marker always means this is the wrong disk.
		const interrupted = onlyPending && !state.initialized;
		if (
			!store ||
			(!interrupted && !files.includes("store-id")) ||
			(await readFile(interrupted ? pendingMarker : marker, "utf8")) !== store.id
		) {
			throw new Error(wrongInstallation);
		}
		if (interrupted) await completeMarker(store.id);
		await client.query("commit");
	} else {
		if (skip === "true" || state.occupied || (files.length > 0 && !onlyPending)) {
			throw new Error(
				"This proof of concept needs a fresh, dedicated PostgreSQL database and empty workerd disk",
			);
		}
		const id = randomUUID();
		if (onlyPending) await rm(pendingMarker);
		await writeFile(pendingMarker, id, { flag: "wx", mode: 0o600, flush: true });
		await syncStorage();
		await client.query(await readFile(new URL("./signals.sql", import.meta.url), "utf8"));
		await client.query("insert into workerd_store (id) values ($1)", [id]);
		await client.query("commit");
		await completeMarker(id);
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
				(className = "Api", uniqueKey = "sugabots-api"),
				(className = "ClusterWorkflow", uniqueKey = "sugabots-turn", enableSql = true),
				(className = "Delivery", uniqueKey = "sugabots-delivery", enableSql = true)
			],
			durableObjectStorage = (localDisk = "store"),
			bindings = [
				(name = "API", durableObjectNamespace = "Api"),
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

async function completeMarker(id) {
	await rename(pendingMarker, marker);
	await syncStorage();
	// A launcher using another database can't see our advisory lock. Never
	// start workerd on a disk it claimed while we were committing.
	if ((await readFile(marker, "utf8")) !== id) throw new Error(wrongInstallation);
}

async function syncStorage() {
	const directory = await open(storage, "r");
	try {
		await directory.sync();
	} finally {
		await directory.close();
	}
}
