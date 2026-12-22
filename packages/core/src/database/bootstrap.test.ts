import { DatabaseSync } from "node:sqlite";
import { testStorage } from "@sugabots/workflow/sqlite-storage.test-support";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-sqlite";
import { describe, expect, it } from "vitest";
import { BOOTSTRAP_VERSION, bootstrapSql, initialize } from "./bootstrap.ts";
import * as schema from "./schema.ts";
import { UUID_V7_SQL } from "./sql.ts";

const WORKSPACE_ID = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";
const WORKSPACE_KEY = "2e3f4a5b";
const OTHER_WORKSPACE_ID = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5c";
const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** A new in-memory database made by the bootstrap script, with foreign keys enforced as Durable Objects enforce them. */
function bootstrapped(workspaceId?: string, previousVersion?: number) {
	const client = new DatabaseSync(":memory:", { enableForeignKeyConstraints: true });
	// These tables gained constraints involving their new columns, so SQLite
	// cannot drop the columns to recreate the earlier layout.
	if (previousVersion && previousVersion < 8) {
		client.exec(`
			create table automation (
				id text primary key, workspace_id text, project_id text, name text, created_by_id text, created_at integer,
				deleted_at integer, pause_after_failures_pending_at integer
			);
			create table file_version (
				id text primary key, file_id text, number integer, content_type text,
				size integer, author_bot_id text, author_member_id text, created_at integer
			);
		`);
	}
	const layout = bootstrapSql(workspaceId);
	client.exec(previousVersion ? layout.replace("'personal', 'draft'", "'personal'") : layout);
	if (previousVersion) {
		client.exec(`
			${
				previousVersion < 8
					? `drop trigger save_attachment_insert;
			drop trigger save_attachment_update;
			drop trigger original_blob_deletion;`
					: ""
			}
			drop trigger bot_handle_insert;
			drop trigger bot_handle_update;
			drop trigger bot_handle_changed;
			drop table member_handle;
			alter table bot drop column handle_since;
			update sugabots_schema set version = ${previousVersion};
		`);
		if (previousVersion < 8)
			client.exec(`
			alter table bot drop column access_revision;
			alter table project drop column direct_chat_access;
			alter table message drop column time_zone;
			alter table workspace add column time_zone text not null default 'UTC';
		`);
		if (previousVersion === 5)
			client.exec("alter table tool_call drop column connector_write_dispatched");
		if (previousVersion < 7) {
			client.exec("alter table project_member drop column pin_position");
			client.exec("alter table pinned_bot drop column pin_position");
		}
	}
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
		run("insert into user (id, name, email) values (?, ?, ?)", id, id, `${id}@example.com`);
		run("insert into membership (workspace_id, user_id, role) values ('w', ?, ?)", id, role);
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

describe("opening a stored installation", () => {
	it("reopens a supported schema with its existing data", () => {
		const database = bootstrapped();
		try {
			workspaceWithBot(database);
			initialize(testStorage(database.client));
			expect(database.all("select slug from workspace")).toEqual([{ slug: "acme" }]);
		} finally {
			database.client.close();
		}
	});

	it.each([5, 6, 7, 8])(
		"upgrades version %i once and keeps each member's pins in display order",
		(version) => {
			const database = bootstrapped(WORKSPACE_ID, version);
			try {
				const { defaultProjectId } = workspaceWithBot(database);
				database.run(
					"insert into project_member (workspace_id, project_id, member_id) values ('w', ?, 'owner')",
					defaultProjectId,
				);
				database.run(
					"insert into bot (id, workspace_id, name, handle, color, eyes, created_by_id) values ('c', 'w', 'Assistant', 'assistant', 'blue', 'round', 'owner')",
				);
				database.run(
					"insert into pinned_bot (workspace_id, member_id, bot_id) values ('w', 'owner', 'b'), ('w', 'owner', 'c'), ('w', 'admin', 'b')",
				);
				if (version >= 7)
					database.run(
						"update pinned_bot set pin_position=1 where bot_id='b' and member_id='owner'",
					);
				const storage = testStorage(database.client);
				expect(() => initialize(storage, OTHER_WORKSPACE_ID)).toThrow(/holds workspace/);
				expect(database.all("select version from sugabots_schema")).toEqual([{ version }]);
				initialize(storage, WORKSPACE_ID);
				initialize(storage, WORKSPACE_ID);
				expect(database.all("select slug from workspace")).toEqual([{ slug: "acme" }]);
				expect(database.all("select connector_write_dispatched from tool_call")).toEqual([]);
				expect(database.all("select pin_position from project_member")).toEqual([
					{ pin_position: null },
				]);
				expect(
					database.all(
						"select member_id, bot_id, pin_position from pinned_bot order by member_id, pin_position",
					),
				).toEqual([
					{ member_id: "admin", bot_id: "b", pin_position: 0 },
					{ member_id: "owner", bot_id: "c", pin_position: 0 },
					{ member_id: "owner", bot_id: "b", pin_position: 1 },
				]);
				expect(database.all("select version from sugabots_schema")).toEqual([
					{ version: BOOTSTRAP_VERSION },
				]);
			} finally {
				database.client.close();
			}
		},
	);

	it("keeps unambiguous handles ahead of numbered replacements and never redirects old mentions", () => {
		const database = bootstrapped(WORKSPACE_ID, 8);
		const { client, all } = database;
		try {
			const { defaultProjectId } = workspaceWithBot(database);
			projectChat(database, "chat", defaultProjectId);
			client.exec(`
				insert into user(id,name,email) values
					('a','Sam Rose','a@example.com'), ('b','Sam-Rose','b@example.com'),
					('c','Sam Rose 2','c@example.com'), ('d','Assistant 2','d@example.com'),
					('e','Former reader','e@example.com');
				insert into membership(workspace_id,user_id,role,created_at)
					select 'w',id,'editor',1 from user where id in ('a','b','c','d');
				insert into read_cursor(chat_id,member_id,read_through,created_at) values ('chat','e',2,2);
				insert into bot(workspace_id,name,handle,color,eyes,created_by_id,visibility,created_at,deleted) values
					('w','First','assistant','green','pill','a','personal',3,0),
					('w','Second','assistant','green','pill','b','personal',3,0),
					('w','Shared','assistant','green','pill','owner','public',4,0),
					('w','News','everyone','green','pill','owner','public',4,0),
					('w','Archived','former-reader','green','pill','owner','public',4,1);
			`);
			initialize(testStorage(client), WORKSPACE_ID);
			expect(
				all(`select name,handle, assigned_at<=5 as original from member_handle join user on user.id=user_id
				union all select name,handle,handle_since<=5 from bot where not deleted`),
			).toEqual(
				expect.arrayContaining([
					{ name: "Sam Rose", handle: "sam-rose", original: 0 },
					{ name: "Sam-Rose", handle: "sam-rose-3", original: 0 },
					{ name: "Sam Rose 2", handle: "sam-rose-2", original: 1 },
					{ name: "Assistant 2", handle: "assistant-2", original: 1 },
					{ name: "First", handle: "assistant", original: 0 },
					{ name: "Second", handle: "assistant", original: 0 },
					{ name: "Shared", handle: "assistant-3", original: 0 },
					{ name: "News", handle: "everyone-2", original: 0 },
					{ name: "Former reader", handle: "former-reader", original: 0 },
				]),
			);
			expect(() => client.exec("update bot set visibility='public' where name='First'")).toThrow(
				/UNIQUE/,
			);
			client.exec("delete from user where id='b'");
			client.exec("update bot set visibility='draft' where name='Shared'");
			expect(all("pragma foreign_key_check")).toEqual([]);
		} finally {
			client.close();
		}
	});

	it("upgrades sent attachments and active calendars without publishing drafts or rewriting history", () => {
		const database = bootstrapped(WORKSPACE_ID, 7);
		try {
			const { defaultProjectId } = workspaceWithBot(database);
			projectChat(database, "chat", defaultProjectId);
			database.client.exec(`
				update workspace set time_zone = 'Australia/Sydney';
				insert into message (id, chat_id, author_member_id, status, parts, content) values
					('past', 'chat', 'owner', 'complete', '[]', 'Done'),
					('active', 'chat', 'owner', 'complete', '[]', 'Read this');
				insert into turn (id, chat_id, bot_id, trigger_message_id, status, model, started_at)
					values ('turn', 'chat', 'b', 'active', 'waiting', 'model', 0);
				insert into chat_file (id, chat_id, message_id, kind, name, content_type, size, uploader_id, position) values
					('sent', 'chat', 'active', 'attachment', 'list.txt', 'text/plain', 15, 'owner', 0),
					('draft', 'chat', null, 'attachment', 'private.txt', 'text/plain', 30, 'owner', null);
			`);
			initialize(testStorage(database.client), WORKSPACE_ID);
			expect(database.all("select id, time_zone from message order by id")).toEqual([
				{ id: "active", time_zone: "Australia/Sydney" },
				{ id: "past", time_zone: null },
			]);
			expect(database.all("select file_id, original_key, original_name from file_version")).toEqual(
				[{ file_id: "sent", original_key: "chats/chat/files/sent", original_name: "list.txt" }],
			);
			expect(database.all("select id from chat_file order by id")).toEqual([
				{ id: "draft" },
				{ id: "sent" },
			]);
		} finally {
			database.client.close();
		}
	});

	it.each([4, BOOTSTRAP_VERSION + 1])("refuses version %i without writing to it", (version) => {
		const database = bootstrapped();
		try {
			database.run("update sugabots_schema set version = ?", version);
			const before = database.all("select total_changes() as changes");
			expect(() => initialize(testStorage(database.client))).toThrow(/incompatible/);
			expect(database.all("select total_changes() as changes")).toEqual(before);
		} finally {
			database.client.close();
		}
	});

	it("reopens a workspace's database for that workspace only, writing nothing when it refuses", () => {
		const database = bootstrapped(WORKSPACE_ID);
		try {
			initialize(testStorage(database.client), WORKSPACE_ID.toUpperCase());

			const before = database.all("select total_changes() as changes");
			expect(() => initialize(testStorage(database.client), OTHER_WORKSPACE_ID)).toThrow(
				`holds workspace ${WORKSPACE_ID}, not workspace ${OTHER_WORKSPACE_ID}`,
			);
			expect(() => initialize(testStorage(database.client))).toThrow(/not no workspace/);
			expect(database.all("select total_changes() as changes")).toEqual(before);
		} finally {
			database.client.close();
		}
	});

	it("refuses to open a database that holds no workspace as a workspace's", () => {
		const database = bootstrapped();
		try {
			expect(() => initialize(testStorage(database.client), WORKSPACE_ID)).toThrow(
				/holds no workspace/,
			);
		} finally {
			database.client.close();
		}
	});

	it.each(["not-a-uuid", `${WORKSPACE_ID}'); drop table "workspace"; --`])(
		"refuses workspace id %j before reading or writing anything",
		(workspaceId) => {
			const client = new DatabaseSync(":memory:");
			try {
				expect(() => initialize(testStorage(client), workspaceId)).toThrow(/UUID/);
				expect(() => bootstrapSql(workspaceId)).toThrow(/UUID/);
				expect(client.prepare("select name from sqlite_schema").all()).toEqual([]);
			} finally {
				client.close();
			}
		},
	);
});

describe("bootstrapSql", () => {
	it("runs again on a database it made, and records its version", () => {
		const database = bootstrapped();
		database.client.exec(bootstrapSql());

		expect(database.all("select version from sugabots_schema")).toEqual([
			{ version: BOOTSTRAP_VERSION },
		]);
	});

	it("ends every id a workspace's database mints with its key, however the row is inserted", async () => {
		const database = bootstrapped(WORKSPACE_ID);
		const [made] = await database.db
			.insert(schema.workspace)
			.values({ id: WORKSPACE_ID, name: "Acme", slug: "acme" })
			.returning();
		const [member] = await database.db
			.insert(schema.user)
			.values({ name: "Owner", email: "owner@example.com" })
			.returning();
		if (!made || !member) throw new Error("Nothing was inserted");
		database.run(
			"insert into membership (workspace_id, user_id, role) values (?, ?, 'owner')",
			WORKSPACE_ID,
			member.id,
		);
		database.run(
			"insert into bot (workspace_id, name, handle, color, eyes, created_by_id) values (?, 'Helper', 'helper', 'blue', 'round', ?)",
			WORKSPACE_ID,
			member.id,
		);
		const [minted] = database.all<{ id: string }>(`select ${UUID_V7_SQL} as id`);

		const ids = [
			member.id,
			...database
				.all<{ id: string }>("select id from bot union all select id from project")
				.map((row) => row.id),
			minted?.id,
		];
		expect(ids).toHaveLength(4);
		for (const id of ids) {
			expect(id).toMatch(UUID_V7);
			expect(id?.slice(-8)).toBe(WORKSPACE_KEY);
		}
		expect(database.all("select workspace_id from sugabots_schema")).toEqual([
			{ workspace_id: WORKSPACE_ID },
		]);
	});

	it("mints ids with random last digits in a database that holds no workspace", () => {
		const database = bootstrapped();
		database.run(
			"insert into user (name, email) values ('A', 'a@example.com'), ('B', 'b@example.com')",
		);

		const ids = database.all<{ id: string }>("select id from user").map((row) => row.id);
		expect(ids.every((id) => UUID_V7.test(id))).toBe(true);
		expect(ids[0]?.slice(-8)).not.toBe(ids[1]?.slice(-8));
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

	it("keeps workspace administration separate from project membership and bot access", () => {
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
		database.run("update bot set visibility = 'private' where id = 'b'");
		database.run("update membership set role = 'admin' where user_id = 'editor'");
		expect(database.all("select * from project_member")).toEqual([]);
		expect(database.all("select * from bot_member")).toEqual([]);
		expect(database.all("select * from bot_manager")).toEqual([]);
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

	it("deletes a chat with its kind row without queuing the entire folder", () => {
		const database = bootstrapped();
		const { defaultProjectId } = workspaceWithBot(database);
		projectChat(database, "c", defaultProjectId);

		database.run("delete from project_chat where chat_id = 'c'");

		expect(database.all("select id from chat")).toEqual([]);
		expect(database.all("select prefix from blob_deletion")).toEqual([]);
	});

	it("queues each long result when its call or its chat goes", () => {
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
			{ prefix: "chats/c/files/result-call-1" },
			{ prefix: "chats/c/files/result-call-2" },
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
			"insert into session (id, token, user_id, expires_at) values ('s', 'token', 'owner', 0)",
		);

		database.run("delete from user where id = 'owner'");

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
		expect(
			database.all(`select highlight(message_search, 0, '[', ']') as excerpt
			from message_search where message_search match 'hotel'`),
		).toEqual([{ excerpt: "Booking [hotels]" }]);

		database.run("update message set content = 'Booking flights' where id = 'm'");
		expect(words('"hotel"')).toEqual([]);
		expect(words('"flight"')).toEqual([{ message_id: "m" }]);

		database.run("delete from chat where id = 'c'");
		expect(words('"flight"')).toEqual([]);
		expect(database.all("select * from message_search_row")).toEqual([]);
		for (const index of ["message_search", "message_search_trigram"]) {
			// With rank=1 SQLite also verifies that the index agrees with its external content.
			database.run(`insert into ${index}(${index},rank) values('integrity-check',1)`);
		}
	});
});
