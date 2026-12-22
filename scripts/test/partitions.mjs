import assert from "node:assert/strict";
import { cpSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

/** Only open files from a stopped disposable host. File naming here is
 * specific to the pinned standalone runtime, never a hosted storage API. */
function inspect(volume, namespace, read) {
	const root = join(volume, "state", namespace);
	const results = [];
	for (const name of readdirSync(root)) {
		if (!/^[0-9a-f]{64}\.sqlite$/.test(name)) continue;
		const db = new DatabaseSync(join(root, name), { readOnly: true });
		try {
			// deleteAll can leave an empty file.
			if (!db.prepare("select 1 from sqlite_schema where name='sugabots_schema'").get()) continue;
			assert.deepEqual(db.prepare("pragma foreign_key_check").all(), []);
			results.push(read(db));
		} finally {
			db.close();
		}
	}
	return results;
}

export function checkPartitions(volume, { expected, drained = true, includeRetired = true } = {}) {
	const directories = inspect(volume, "sugabots", (db) => {
		for (const table of [
			"chat",
			"message",
			"project",
			"bot",
			"model_provider",
			"file",
			"turn",
			"tool_call",
			"workflow_execution",
		])
			assert.equal(db.prepare(`select count(*) as n from ${table}`).get().n, 0, table);
		assert.ok(db.prepare("select count(*) as n from account").get().n > 0);
		if (drained) {
			assert.equal(db.prepare("select count(*) as n from workspace_outbox").get().n, 0);
			assert.equal(db.prepare("select count(*) as n from slug_claim").get().n, 0);
		}
		const active = db
			.prepare("select id from workspace_route where phase='active'")
			.all()
			.map((row) => row.id);
		const allocated = db
			.prepare("select id from workspace_route")
			.all()
			.map((row) => row.id);
		assert.deepEqual(
			active.toSorted(),
			db
				.prepare("select id from workspace")
				.all()
				.map((row) => row.id)
				.toSorted(),
		);
		return {
			active,
			allocated,
			events: db.prepare("select type,payload from event order by seq").all(),
		};
	});
	assert.equal(directories.length, 1);
	const [directory] = directories;
	const workspaces = inspect(volume, "workspaces", (db) => {
		const { workspace_id: id } = db.prepare("select workspace_id from sugabots_schema").get();
		assert.ok(directory.allocated.includes(id), "No database for an unregistered key");
		for (const table of ["session", "account", "verification"])
			assert.equal(db.prepare(`select count(*) as n from ${table}`).get().n, 0, table);
		const actual = db.prepare("select id from workspace").all();
		assert.deepEqual(
			actual.map((row) => row.id),
			directory.active.includes(id) ? [id] : [],
		);
		for (const table of [
			"bot",
			"project",
			"chat",
			"message",
			"file",
			"turn",
			"tool_call",
			"model_provider",
		]) {
			const wrong = db
				.prepare(`select id from ${table} where substr(id,-8)<>? limit 1`)
				.get(id.slice(-8));
			assert.equal(wrong, undefined, table);
		}
		const queue = db.prepare("select count(*) as n from directory_outbox").get().n;
		if (drained) assert.equal(queue, 0);
		return { id, queue, events: db.prepare("select type,payload from event order by seq").all() };
	});
	const active = directory.active.toSorted();
	if (expected) assert.deepEqual(active, expected.toSorted());
	if (!includeRetired) assert.equal(workspaces.length, active.length);
	assert.deepEqual(
		workspaces
			.map((row) => row.id)
			.filter((id) => active.includes(id))
			.toSorted(),
		active,
	);
	return { directory, workspaces };
}

/** Reproduce an incomplete restore on a separate copy. There are no
 * incoming workspace requests between the health check and inspecting the
 * rebuilt indexes. This is a failure test, never a backup procedure. */
export async function checkAlarmRepair(server) {
	await server.stop();
	const copy = join(server.directory, "missing-index");
	const { directory } = checkPartitions(server.directory);
	for (const path of ["state", "files"])
		cpSync(join(server.directory, path), join(copy, path), {
			recursive: true,
			filter: (source) => !source.includes("metadata.sqlite"),
		});
	await server.start(copy, { reopen: true });
	const health = await fetch(`${server.origin}/api/health`);
	assert.equal(health.status, 200);
	await health.body?.cancel();
	await new Promise((resolve) => setTimeout(resolve, 3000));
	await server.stop();
	const index = new DatabaseSync(join(copy, "state", "workspaces", "metadata.sqlite"), {
		readOnly: true,
	});
	try {
		const ids = index
			.prepare("select actor_name from _cf_ALARM")
			.all()
			.map((row) => row.actor_name);
		assert.deepEqual(ids.toSorted(), directory.active.toSorted());
	} finally {
		index.close();
	}
	console.log(
		"One health check rebuilt a missing standalone workspace alarm index on a disposable copy",
	);
}
