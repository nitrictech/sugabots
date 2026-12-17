import { DatabaseSync } from "node:sqlite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-sqlite";
import { describe, expect, it } from "vitest";
import { BOOTSTRAP_VERSION, bootstrapSql } from "./bootstrap.ts";
import * as schema from "./schema.ts";

/** A new in-memory database made by the bootstrap script, with foreign keys enforced as Durable Objects enforce them. */
function bootstrapped() {
	const client = new DatabaseSync(":memory:", { enableForeignKeyConstraints: true });
	client.exec(bootstrapSql);
	const all = <Row>(query: string, ...params: (string | number | null)[]) =>
		client.prepare(query).all(...params) as Row[];
	const run = (query: string, ...params: (string | number | null)[]) =>
		client.prepare(query).run(...params);
	return { client, all, run, db: drizzle({ client }) };
}

/** A workspace with an owner, an admin and an editor, and a public bot the owner made. */
function workspaceWithBot(database: ReturnType<typeof bootstrapped>) {
	const { run, all } = database;
	run("insert into workspace (id, name, slug) values ('w', 'Acme', 'acme')");
	for (const [id, role] of [
		["owner", "owner"],
		["admin", "admin"],
		["editor", "editor"],
	] as const) {
		run("insert into member (id, name, email) values (?, ?, ?)", id, id, `${id}@example.com`);
		run("insert into membership (workspace_id, member_id, role) values ('w', ?, ?)", id, role);
	}
	run(
		"insert into bot (id, workspace_id, name, handle, color, eyes, created_by_id) values ('b', 'w', 'Helper', 'helper', 'blue', 'round', 'owner')",
	);
	const [defaultProject] = all<{ id: string }>(
		"select id from project where default_of_bot_id = 'b'",
	);
	if (!defaultProject) throw new Error("The bot has no default project");
	return { defaultProjectId: defaultProject.id };
}

/** A project chat in `projectId`, made as the code makes one: the chat, then its kind row, in one transaction. */
function projectChat(database: ReturnType<typeof bootstrapped>, chatId: string, projectId: string) {
	database.client.exec("begin");
	database.run(
		"insert into chat (id, workspace_id, kind, title) values (?, 'w', 'project_chat', 'Chat')",
		chatId,
	);
	database.run(
		"insert into project_chat (chat_id, workspace_id, project_id) values (?, 'w', ?)",
		chatId,
		projectId,
	);
	database.client.exec("commit");
}

describe("bootstrapSql", () => {
	it("runs again on a database it made, and records its version", () => {
		const database = bootstrapped();
		database.client.exec(bootstrapSql);

		expect(database.all("select version from sugabots_schema")).toEqual([
			{ version: BOOTSTRAP_VERSION },
		]);
	});

	it("stores dates, booleans, JSON and minted UUID v7 ids as the schema reads them", async () => {
		const { db } = bootstrapped();
		const before = Date.now();

		const [made] = await db
			.insert(schema.workspace)
			.values({ name: "Acme", slug: "acme" })
			.returning();

		expect(made?.id).toMatch(
			/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
		);
		expect(made?.createdAt).toBeInstanceOf(Date);
		expect(made?.createdAt.getTime()).toBeGreaterThanOrEqual(before - 1);
		expect(made?.deleting).toBe(false);

		await db
			.insert(schema.lane)
			.values({ key: "k", state: "running", executionId: "e", payload: { steps: [1, 2] } });
		const [lane] = await db.select().from(schema.lane).where(eq(schema.lane.key, "k"));
		expect(lane?.payload).toEqual({ steps: [1, 2] });
		expect(lane?.updatedAt).toBeInstanceOf(Date);
	});

	it("gives a new bot a default project it leads, and adds admins to projects members make", () => {
		const database = bootstrapped();
		const { defaultProjectId } = workspaceWithBot(database);

		expect(
			database.all(
				"select project_id, bot_id from project_bot where project_id = ?",
				defaultProjectId,
			),
		).toEqual([{ project_id: defaultProjectId, bot_id: "b" }]);
		expect(
			database.all("select * from project_member where project_id = ?", defaultProjectId),
		).toEqual([]);

		database.run(
			"insert into project (id, workspace_id, name, slug, lead_bot_id) values ('p', 'w', 'Launch', 'launch', 'b')",
		);
		expect(
			database.all<{ member_id: string }>(
				"select member_id from project_member where project_id = 'p' order by member_id",
			),
		).toEqual([{ member_id: "admin" }, { member_id: "owner" }]);

		database.run("update membership set role = 'admin' where member_id = 'editor'");
		expect(
			database.all("select project_id from project_member where member_id = 'editor'"),
		).toEqual([{ project_id: "p" }]);
	});

	it("adds the owner and admins to a private bot, and a new admin to every private bot, but not one leaving", () => {
		const database = bootstrapped();
		workspaceWithBot(database);

		database.run("update bot set visibility = 'private' where id = 'b'");
		expect(
			database.all("select member_id from bot_member where bot_id = 'b' order by member_id"),
		).toEqual([{ member_id: "admin" }, { member_id: "owner" }]);

		database.run("update membership set leaving = 1, role = 'admin' where member_id = 'editor'");
		expect(database.all("select * from bot_member where member_id = 'editor'")).toEqual([]);
	});

	it("deletes a bot with the default project it leads, but not while it leads a project members made", () => {
		const database = bootstrapped();
		workspaceWithBot(database);
		database.run(
			"insert into project (id, workspace_id, name, slug, lead_bot_id) values ('p', 'w', 'Launch', 'launch', 'b')",
		);

		expect(() => database.run("delete from bot where id = 'b'")).toThrow(/FOREIGN KEY/);

		database.run("delete from project where id = 'p'");
		database.run("delete from bot where id = 'b'");
		expect(database.all("select id from project")).toEqual([]);
	});

	it("refuses at commit a chat without the kind row its kind says", () => {
		const database = bootstrapped();
		workspaceWithBot(database);

		database.client.exec("begin");
		database.run(
			"insert into chat (id, workspace_id, kind, title) values ('c', 'w', 'run', 'Run')",
		);
		expect(() => database.client.exec("commit")).toThrow(/FOREIGN KEY/);
		database.client.exec("rollback");

		expect(database.all("select id from chat")).toEqual([]);
	});

	it("deletes a chat with its kind row, and queues the chat's blobs", () => {
		const database = bootstrapped();
		const { defaultProjectId } = workspaceWithBot(database);
		projectChat(database, "c", defaultProjectId);

		database.run("delete from project_chat where chat_id = 'c'");

		expect(database.all("select id from chat")).toEqual([]);
		expect(database.all("select prefix from blob_deletion")).toEqual([{ prefix: "chats/c" }]);
	});

	it("queues a long tool result's blob when its call goes, and leaves it to the folder when its chat goes", () => {
		const database = bootstrapped();
		const { defaultProjectId } = workspaceWithBot(database);
		projectChat(database, "c", defaultProjectId);
		database.run(
			"insert into message (id, chat_id, author_bot_id, status, parts, content) values ('m', 'c', 'b', 'complete', '[]', 'Done')",
		);
		database.run(
			"insert into turn (id, chat_id, bot_id, trigger_message_id, status, model, started_at) values ('t', 'c', 'b', 'm', 'done', 'model', 0)",
		);
		for (const id of ["call-1", "call-2"]) {
			database.run(
				"insert into tool_call (id, chat_id, message_id, turn_id, tool, input, at_offset) values (?, 'c', 'm', 't', 'read', '{}', 0)",
				id,
			);
			database.run(
				"insert into tool_call_long_result (id, chat_id, tool_call_id, content_type, size) values (?, 'c', ?, 'text/plain', 1)",
				`result-${id}`,
				id,
			);
		}

		database.run("delete from tool_call where id = 'call-1'");
		database.run("delete from chat where id = 'c'");

		expect(database.all("select prefix from blob_deletion order by prefix")).toEqual([
			{ prefix: "chats/c" },
			{ prefix: "chats/c/files/result-call-1" },
		]);
	});

	it("queues a GitHub app's uninstall when its connector goes with its project", () => {
		const database = bootstrapped();
		const { defaultProjectId } = workspaceWithBot(database);
		database.run(
			`insert into connector (id, workspace_id, project_id, name, handle, kind, url, settings, app_credential_encrypted)
			values ('gh', 'w', ?, 'GitHub', 'github', 'github', 'https://github.com',
				'{"kind":"github","appId":12,"installationId":34}', 'sealed')`,
			defaultProjectId,
		);

		database.run("delete from bot where id = 'b'");

		expect(
			database.all(
				"select connector_id, app_id, installation_id, app_credential_encrypted from github_uninstall",
			),
		).toEqual([
			{ connector_id: "gh", app_id: 12, installation_id: 34, app_credential_encrypted: "sealed" },
		]);
	});

	it("stores session.ended on the member's stream when a session goes", () => {
		const database = bootstrapped();
		workspaceWithBot(database);
		database.run(
			"insert into session (id, token, member_id, expires_at) values ('s', 'token', 'owner', 0)",
		);

		database.run("delete from member where id = 'owner'");

		const events = database.all<{ stream: string; type: string; payload: string }>(
			"select stream, type, payload from event",
		);
		expect(events.map((event) => ({ ...event, payload: JSON.parse(event.payload) }))).toEqual([
			{
				stream: "member:owner",
				type: "session.ended",
				payload: { v: 1, type: "session.ended", sessionId: "s" },
			},
		]);
	});

	it("never hands out a pruned event's seq again", () => {
		const database = bootstrapped();
		database.run("insert into event (stream, type, payload) values ('s', 't', '{}')");
		database.run("delete from event");
		database.run("insert into event (stream, type, payload) values ('s', 't', '{}')");

		expect(database.all("select seq from event")).toEqual([{ seq: 2 }]);
	});

	it("searches complete messages by stemmed word and by substring, and forgets them as they change or go", () => {
		const database = bootstrapped();
		const { defaultProjectId } = workspaceWithBot(database);
		projectChat(database, "c", defaultProjectId);
		const words = (query: string) =>
			database.all(
				`select r.message_id from message_search
				join message_search_row r on r.rowid = message_search.rowid
				where message_search match ?`,
				query,
			);
		const substrings = (query: string) =>
			database.all(
				`select r.message_id from message_search_trigram
				join message_search_row r on r.rowid = message_search_trigram.rowid
				where message_search_trigram match ?`,
				query,
			);

		database.run(
			"insert into message (id, chat_id, author_bot_id, status, parts, content) values ('m', 'c', 'b', 'writing', '[]', 'Booking hotels')",
		);
		expect(words('"hotel"')).toEqual([]);

		database.run("update message set status = 'complete' where id = 'm'");
		expect(words('"hotel"')).toEqual([{ message_id: "m" }]);
		expect(substrings('"OTEL"')).toEqual([{ message_id: "m" }]);

		database.run("update message set content = 'Booking flights' where id = 'm'");
		expect(words('"hotel"')).toEqual([]);
		expect(words('"flight"')).toEqual([{ message_id: "m" }]);

		database.run("delete from chat where id = 'c'");
		expect(words('"flight"')).toEqual([]);
		expect(database.all("select * from message_search_row")).toEqual([]);
	});
});
