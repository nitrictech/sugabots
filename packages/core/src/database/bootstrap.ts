import type { DurableObjectStorage } from "@cloudflare/workers-types";
import * as schema from "./schema.ts";
import { schemaDdl, type TableAdditions } from "./sqlite-ddl.ts";

/**
 * The schema version `bootstrapSql` makes. Raise it with any change to the
 * schema: a database records the version it was made at in `sugabots_schema`,
 * and there are no migrations, so one made at another version must be made
 * again rather than used.
 */
export const BOOTSTRAP_VERSION = 1;

/** The kinds of chat, each with the table that says what makes a chat that kind. */
const CHAT_KIND_TABLES = {
	project_chat: "project_chat",
	run: "run",
	automation_feed: "automation_feed",
	system_chat: "system_chat",
} as const;

/**
 * What Drizzle can't declare on a table.
 *
 * Every chat has the kind row its kind says, checked when the transaction
 * commits, as the kind row is written after the chat: a hidden generated
 * column per kind holds the chat's id while the chat is that kind, with a
 * deferred foreign key to the kind's table. A chat deleted again before the
 * commit needs none.
 */
const TABLE_ADDITIONS: Record<string, TableAdditions> = {
	chat: {
		columns: Object.keys(CHAT_KIND_TABLES).map(
			(kind) =>
				`"${kind}_kind_row" text generated always as (case when "kind" = '${kind}' then "id" end) virtual`,
		),
		constraints: Object.entries(CHAT_KIND_TABLES).map(
			([kind, table]) =>
				`constraint "chat_has_kind_row_${kind}" foreign key ("${kind}_kind_row") references "${table}" ("chat_id") deferrable initially deferred`,
		),
	},
};

/**
 * Triggers keeping what every route that writes a table must keep, whatever
 * deletes or inserts the row: a statement of the code's, or a cascade.
 */
const TRIGGERS = [
	// A chat goes with its kind row, however that is deleted; the kind row goes
	// with its chat by its foreign key.
	...Object.values(CHAT_KIND_TABLES).map(
		(table) => `create trigger if not exists "${table}_chat_deletion"
after delete on "${table}"
begin
	delete from "chat" where "id" = old."chat_id";
end`,
	),

	// A deleted chat's blobs, kept under `chats/<id>`, are queued for deletion.
	`create trigger if not exists "chat_blob_deletion"
after delete on "chat"
begin
	insert into "blob_deletion" ("prefix") values ('chats/' || old."id");
end`,

	// A written file keeps its versions under `files/<id>`.
	`create trigger if not exists "file_blob_deletion"
after delete on "file"
begin
	insert into "blob_deletion" ("prefix") values ('files/' || old."id");
end`,

	// A long result's row goes with its call, as when its reply starts again or
	// the bot stays silent, and nothing names its blob after that. One deleted
	// with its chat is left to `chat_blob_deletion`, which queues the folder.
	`create trigger if not exists "tool_call_long_result_blob_deletion"
after delete on "tool_call_long_result"
when exists (select 1 from "chat" where "id" = old."chat_id")
begin
	insert into "blob_deletion" ("prefix") values ('chats/' || old."chat_id" || '/files/' || old."id");
end`,

	// Deleting a GitHub connector whose app was made, however it goes, queues
	// the app's uninstall. One with no installation recorded may still have been
	// installed before GitHub sent its member back, so its uninstall names none.
	`create trigger if not exists "connector_github_uninstall"
after delete on "connector"
when old."kind" = 'github' and old."app_credential_encrypted" is not null
begin
	insert into "github_uninstall" ("workspace_id", "connector_id", "app_id", "installation_id", "app_credential_encrypted")
	values (
		old."workspace_id",
		old."id",
		cast(old."settings" ->> '$.appId' as integer),
		cast(old."settings" ->> '$.installationId' as integer),
		old."app_credential_encrypted"
	);
end`,

	// Every bot but a system bot has a default project from the moment it is
	// made, with itself as its lead and only bot. Its name, slug and visibility
	// are placeholders: it is never listed or addressed by them.
	`create trigger if not exists "bot_default_project"
after insert on "bot"
when new."system_bot_key" is null
begin
	insert into "project" ("workspace_id", "name", "slug", "visibility", "created_by_id", "lead_bot_id", "default_of_bot_id")
	values (new."workspace_id", new."name", 'bot-' || new."id", 'private', new."created_by_id", new."id", new."id");
	insert into "project_bot" ("workspace_id", "project_id", "bot_id")
	select new."workspace_id", "id", new."id" from "project" where "default_of_bot_id" = new."id";
end`,

	// The owner and admins are members of every project members made, so
	// `project_member` is the whole list of who is in one. Nobody is a member
	// of a default project: whoever reaches its bot reaches it.
	`create trigger if not exists "project_administrators"
after insert on "project"
when new."default_of_bot_id" is null
begin
	insert into "project_member" ("workspace_id", "project_id", "member_id")
	select new."workspace_id", new."id", "member_id"
	from "membership"
	where "workspace_id" = new."workspace_id" and not "leaving" and "role" in ('owner', 'admin')
	on conflict ("project_id", "member_id") do nothing;
end`,

	// Only adds: somebody demoted keeps the projects they are in, and leaves
	// them one at a time.
	...administratorTriggers(
		"administrator_projects",
		`new."role" in ('owner', 'admin')`,
		`insert into "project_member" ("workspace_id", "project_id", "member_id")
	select new."workspace_id", "id", new."member_id"
	from "project"
	where "workspace_id" = new."workspace_id" and "default_of_bot_id" is null
	on conflict ("project_id", "member_id") do nothing;`,
	),

	// The owner and admins are members of every private bot, as of every
	// project members made, so `bot_member` is the whole list of who reaches one.
	...["insert", 'update of "visibility"'].map(
		(
			event,
			index,
		) => `create trigger if not exists "bot_administrators${index === 0 ? "" : "_on_visibility"}"
after ${event} on "bot"
when new."visibility" = 'private'
begin
	insert into "bot_member" ("workspace_id", "bot_id", "member_id")
	select new."workspace_id", new."id", "member_id"
	from "membership"
	where "workspace_id" = new."workspace_id" and "role" in ('owner', 'admin') and not "leaving"
	on conflict ("bot_id", "member_id") do nothing;
end`,
	),

	// Only adds: somebody demoted keeps the private bots they are in.
	...administratorTriggers(
		"administrator_private_bots",
		`new."role" in ('owner', 'admin') and not new."leaving"`,
		`insert into "bot_member" ("workspace_id", "bot_id", "member_id")
	select new."workspace_id", "id", new."member_id"
	from "bot"
	where "workspace_id" = new."workspace_id" and "visibility" = 'private'
	on conflict ("bot_id", "member_id") do nothing;`,
	),

	// A member's streams and desktop viewers end with the session they were
	// opened with: deleting a session, however it goes (signing out, revoking
	// it, resetting a password, or with its member), stores `session.ended` on
	// the member's stream in the same transaction.
	`create trigger if not exists "session_ended"
after delete on "session"
begin
	insert into "event" ("stream", "type", "payload")
	values (
		'member:' || old."member_id",
		'session.ended',
		json_object('v', 1, 'type', 'session.ended', 'sessionId', old."id")
	);
end`,
];

/** A trigger on a membership as it is made, and another as its role changes. */
function administratorTriggers(triggerName: string, when: string, body: string): string[] {
	return ["insert", 'update of "role"'].map(
		(event, index) => `create trigger if not exists "${triggerName}${index === 0 ? "" : "_on_role"}"
after ${event} on "membership"
when ${when}
begin
	${body}
end`,
	);
}

/**
 * What a bot's `search_history` and the workspace search match messages
 * against: complete messages only, as a reply being written rewrites its
 * content every second. `message_search` matches stemmed words, so "hotels"
 * finds "hotel"; `message_search_trigram` matches substrings of three
 * characters or more, in any script, including languages written without
 * spaces. Both use `message_search_row`'s rowid, which VACUUM keeps, unlike
 * `message`'s own.
 */
const MESSAGE_SEARCH = [
	`create table if not exists "message_search_row" (
	"rowid" integer primary key,
	"message_id" text not null unique
)`,
	`create virtual table if not exists "message_search" using fts5(
	"content",
	tokenize = 'porter unicode61 remove_diacritics 2'
)`,
	`create virtual table if not exists "message_search_trigram" using fts5(
	"content",
	tokenize = 'trigram'
)`,
	`create trigger if not exists "message_search_insert"
after insert on "message"
when new."status" = 'complete' and new."content" <> ''
begin
	${indexMessage("new")}
end`,
	`create trigger if not exists "message_search_update"
after update of "content", "status" on "message"
when (old."status" = 'complete' or new."status" = 'complete')
	and (old."content" is not new."content" or old."status" is not new."status")
begin
	${unindexMessage("old")}
	${indexMessage("new", `and new."status" = 'complete' and new."content" <> ''`)}
end`,
	`create trigger if not exists "message_search_delete"
after delete on "message"
when old."status" = 'complete'
begin
	${unindexMessage("old")}
end`,
];

function indexMessage(row: "new", condition = ""): string {
	return `insert into "message_search_row" ("message_id") select ${row}."id" where 1 ${condition};
	insert into "message_search" ("rowid", "content")
	select "rowid", ${row}."content" from "message_search_row" where "message_id" = ${row}."id";
	insert into "message_search_trigram" ("rowid", "content")
	select "rowid", ${row}."content" from "message_search_row" where "message_id" = ${row}."id";`;
}

function unindexMessage(row: "old"): string {
	return `delete from "message_search" where "rowid" = (select "rowid" from "message_search_row" where "message_id" = ${row}."id");
	delete from "message_search_trigram" where "rowid" = (select "rowid" from "message_search_row" where "message_id" = ${row}."id");
	delete from "message_search_row" where "message_id" = ${row}."id";`;
}

const VERSION = [
	`create table if not exists "sugabots_schema" (
	"id" integer primary key check ("id" = 1),
	"version" integer not null
)`,
	`insert into "sugabots_schema" ("id", "version") values (1, ${BOOTSTRAP_VERSION}) on conflict ("id") do nothing`,
];

/**
 * The SQLite statements that make every table, index, view and trigger the
 * schema has, for `exec` as one script: each is skipped if what it makes
 * exists, so it may run on every start. It holds no `begin` or `commit`, so
 * the caller decides the transaction. Before running it on a database that
 * has a `sugabots_schema` row, check that row's version is
 * {@link BOOTSTRAP_VERSION}: this makes nothing that already exists again,
 * so it doesn't change a database made at another version.
 */
export const bootstrapSql = `${[
	...VERSION,
	...schemaDdl(schema, TABLE_ADDITIONS),
	// Satisfying the deferred foreign key on each kind insert would scan
	// every chat. Only the chat of this kind has a non-null reference.
	...Object.keys(CHAT_KIND_TABLES).map((kind) =>
		`create index if not exists "chat_${kind}_kind_idx" on "chat" ("${kind}_kind_row") where "${kind}_kind_row" is not null`,
	),
	...MESSAGE_SEARCH,
	...TRIGGERS,
].join(";\n\n")};\n`;


/** Initial installation is atomic, including the version written before the
 * tables. A different version must be upgraded explicitly before serving.
 */
export function initialize(storage: DurableObjectStorage) {
	const db = storage.sql;
	const installed = db.exec("select 1 from sqlite_schema where type='table' and name='sugabots_schema'").toArray();
	if (installed.length === 0) {
		storage.transactionSync(() => db.exec(bootstrapSql).toArray());
		return;
	}
	const { version } = db.exec<{version: number}>("select version from sugabots_schema where id=1").one();
	if (version !== BOOTSTRAP_VERSION)
		throw new Error(`Sugabots database version ${version} is incompatible with this server (expected ${BOOTSTRAP_VERSION}).`);
}
