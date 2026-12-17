import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { afterAll, expect, it } from "vitest";

// Each case starts its own app container on a new database and volume beside
// the verifier's project, so the main app and its database are never touched.
const {
	WORKERD_TEST_CONTAINER: app,
	COMPOSE_PROJECT_NAME: project,
	POSTGRES_USER: user,
	POSTGRES_PASSWORD: password,
} = process.env;
if (!app || !project?.startsWith("sugabots-workerd-") || !user || !password) {
	throw new Error("Run through docker/workerd/verify.sh with a disposable database");
}

const docker = (...args: string[]) =>
	execFileSync("docker", args, { encoding: "utf8", timeout: 30_000 }).trim();
const image = docker("inspect", "--format", "{{.Image}}", app);
const network = docker(
	"inspect",
	"--format",
	"{{range $name, $_ := .NetworkSettings.Networks}}{{$name}}{{end}}",
	app,
);
const postgres = `${project}_postgres`;
const databaseEnvironment = (database: string) =>
	`DATABASE_URL=postgresql://${user}:${password}@postgres:5432/${database}`;
const query = (database: string, statement: string) =>
	docker(
		"exec",
		postgres,
		"psql",
		"-U",
		user,
		"-d",
		database,
		"-v",
		"ON_ERROR_STOP=1",
		"-Atc",
		statement,
	);

const containers: string[] = [];
const volumes: string[] = [];
const databases: string[] = [];
afterAll(() => {
	if (containers.length > 0) docker("rm", "--force", "--volumes", ...containers);
	if (volumes.length > 0) docker("volume", "rm", ...volumes);
	for (const database of databases) query(user, `drop database ${database} with (force)`);
});

const createDatabase = () => {
	const database = `startup_${randomUUID().replaceAll("-", "")}`;
	query(user, `create database ${database}`);
	databases.push(database);
	return database;
};

/** Runs a command in the image with the volume at the app's storage path. */
const onDisk = (volume: string, command: string, ...args: string[]) =>
	docker(
		"run",
		"--rm",
		"--user",
		"root",
		"--volume",
		`${volume}:/data/workerd`,
		"--entrypoint",
		command,
		image,
		...args,
	);

/** An empty volume owned by the image's user, like a new Compose volume. */
function createVolume() {
	const volume = `${project}_startup_${randomUUID()}`;
	docker("volume", "create", volume);
	volumes.push(volume);
	onDisk(volume, "chown", "node:node", "/data/workerd");
	return volume;
}

const diskEntries = (volume: string) =>
	onDisk(volume, "ls", "-A", "/data/workerd").split("\n").filter(Boolean);
const readOnDisk = (volume: string, name: string) => onDisk(volume, "cat", `/data/workerd/${name}`);
const writeOnDisk = (volume: string, name: string, id: string) =>
	onDisk(volume, "sh", "-c", `printf %s ${id} > /data/workerd/${name}`);
const registeredStore = (database: string) =>
	query(database, "select to_regclass('public.workerd_store') is null") === "t"
		? ""
		: query(database, "select id from workerd_store");

function start(database: string, volume: string, mode: "rw" | "ro" = "rw") {
	const container = docker(
		"run",
		"--detach",
		"--network",
		network,
		"--env",
		databaseEnvironment(database),
		"--env",
		"BETTER_AUTH_SECRET",
		"--env",
		"SECRETS_ENCRYPTION_KEY",
		"--volume",
		`${volume}:/data/workerd:${mode}`,
		image,
	);
	containers.push(container);
	return container;
}

function logs(container: string) {
	const { stdout, stderr } = spawnSync("docker", ["logs", container], { encoding: "utf8" });
	return stdout + stderr;
}

/** Waits for the launcher to exit and returns its exit code and output. */
function failure(container: string) {
	return { code: Number(docker("wait", container)), output: logs(container) };
}

async function listening(container: string) {
	await expect
		.poll(
			() => {
				if (docker("inspect", "--format", "{{.State.Running}}", container) !== "true") {
					throw new Error(`The app exited during startup:\n${logs(container)}`);
				}
				return logs(container).includes("listening on port");
			},
			{ interval: 250, timeout: 60_000 },
		)
		.toBe(true);
}

const sameInstallation = "must belong to the same installation";
const freshInstallation = "needs a fresh, dedicated";

it("rolls back setup on an unwritable disk, starts on the corrected disk and never replaces a marker", async () => {
	const database = createDatabase();
	const volume = createVolume();

	const readOnly = failure(start(database, volume, "ro"));
	expect(readOnly.code).not.toBe(0);
	expect(readOnly.output).toContain("EROFS");
	expect(registeredStore(database)).toBe("");
	expect(diskEntries(volume)).toEqual([]);

	const corrected = start(database, volume);
	await listening(corrected);
	const store = registeredStore(database);
	expect(store).not.toBe("");
	expect(readOnDisk(volume, "store-id")).toBe(store);
	expect(diskEntries(volume)).not.toContain("store-id.pending");
	docker("kill", corrected);

	expect(failure(start(database, createVolume())).output).toContain(sameInstallation);
	const otherInstallation = createVolume();
	const otherStore = randomUUID();
	writeOnDisk(otherInstallation, "store-id", otherStore);
	expect(failure(start(database, otherInstallation)).output).toContain(sameInstallation);
	const otherPending = createVolume();
	// Even a matching pending file can't stand in for an initialized journal.
	writeOnDisk(otherPending, "store-id.pending", store);
	expect(failure(start(database, otherPending)).output).toContain(sameInstallation);

	expect(failure(start(createDatabase(), otherInstallation)).output).toContain(freshInstallation);
	expect(diskEntries(otherInstallation)).toEqual(["store-id"]);
	expect(readOnDisk(otherInstallation, "store-id")).toBe(otherStore);

	const nodeDatabase = createDatabase();
	docker(
		"run",
		"--rm",
		"--network",
		network,
		"--env",
		databaseEnvironment(nodeDatabase),
		image,
		"node",
		"packages/core/src/database/migrate.mjs",
	);
	expect(failure(start(nodeDatabase, createVolume())).output).toContain(freshInstallation);
	expect(registeredStore(nodeDatabase)).toBe("");
}, 240_000);

it("starts over after a stop before the registration commits and completes a marker after it commits", async () => {
	const database = createDatabase();
	const volume = createVolume();
	// Hold the registration's commit until the test inserts a row into the gate.
	query(
		database,
		`create schema startup_gate;
		create table startup_gate.release ();
		create function startup_gate.wait() returns trigger language plpgsql as $$
		begin
			while not exists (select from startup_gate.release) loop perform pg_sleep(0.1); end loop;
			return null;
		end $$;
		create function startup_gate.arm() returns event_trigger language plpgsql as $$
		begin
			if exists (select from pg_event_trigger_ddl_commands() where object_identity = 'public.workerd_store') then
				create constraint trigger gate after insert on public.workerd_store
					deferrable initially deferred for each row execute function startup_gate.wait();
			end if;
		end $$;
		create event trigger startup_gate on ddl_command_end when tag in ('CREATE TABLE')
			execute function startup_gate.arm();`,
	);
	const committing = () =>
		expect
			.poll(
				() =>
					query(
						user,
						`select count(*) from pg_stat_activity where datname = '${database}' and wait_event = 'PgSleep'`,
					),
				{ timeout: 30_000 },
			)
			.toBe("1");

	const killed = start(database, volume);
	await committing();
	const abandoned = readOnDisk(volume, "store-id.pending");
	docker("kill", killed);
	query(
		user,
		`select pg_terminate_backend(pid) from pg_stat_activity where datname = '${database}' and wait_event = 'PgSleep'`,
	);
	expect(registeredStore(database)).toBe("");
	expect(diskEntries(volume)).toEqual(["store-id.pending"]);

	const unrenamed = start(database, volume);
	await committing();
	docker("exec", "--user", "root", unrenamed, "chmod", "555", "/data/workerd");
	query(database, "insert into startup_gate.release default values");
	const renameFailure = failure(unrenamed);
	expect(renameFailure.code).not.toBe(0);
	expect(renameFailure.output).toContain("EACCES");
	const store = registeredStore(database);
	expect(store).not.toBe("");
	expect(store).not.toBe(abandoned);
	expect(diskEntries(volume)).toEqual(["store-id.pending"]);
	expect(readOnDisk(volume, "store-id.pending")).toBe(store);

	const foreign = createVolume();
	writeOnDisk(foreign, "store-id.pending", randomUUID());
	expect(failure(start(database, foreign)).output).toContain(sameInstallation);
	onDisk(volume, "chmod", "755", "/data/workerd");
	query(database, "drop event trigger startup_gate; drop schema startup_gate cascade");
	await listening(start(database, volume));
	expect(registeredStore(database)).toBe(store);
	expect(readOnDisk(volume, "store-id")).toBe(store);
	expect(diskEntries(volume)).not.toContain("store-id.pending");
}, 240_000);
