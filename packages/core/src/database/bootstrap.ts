import type { DurableObjectStorage } from "@cloudflare/workers-types";
import { handleFromName } from "@sugabots/contracts";
import { Ids } from "../ids/ids.ts";
import { AVAILABLE_HANDLE, memberHandleBase, RESERVED_HANDLES_SQL } from "../workspaces/handles.ts";
import * as schema from "./schema.ts";
import { NOW_MILLISECONDS, SCHEMA_TABLE } from "./sql.ts";
import { schemaDdl, type TableAdditions } from "./sqlite-ddl.ts";

/**
 * Version 9 gives members stable handles and supports Shared bot drafts. The first
 * hosted preview used version 5. Earlier previews need a fresh volume.
 */
export const BOOTSTRAP_VERSION = 9;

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

// A draft owns its bytes until the first version of a project file takes over.
// An attachment can be sent on insert (by a bot) or on update (by a member).
const UPLOAD_TRIGGERS = [
	...["insert", "update"].map(
		(event) => `create trigger if not exists "save_attachment_${event}"
after ${event === "insert" ? event : "update of message_id"} on chat_file when new.message_id is not null
begin
	insert into file (id, project_id, created_in_chat_id, kind, title, current_version,
		created_by_member_id, created_by_bot_id, outside_run, created_at, updated_at)
	select new.id, c.project_id, c.id, 'upload', new.name, 1, new.uploader_id, m.author_bot_id,
		case when r.trigger_kind in ('github', 'webhook') then r.trigger_kind end,
		m.created_at, max(m.created_at, new.updated_at)
	from placed_chat c join message m on m.chat_id = c.id and m.id = new.message_id
	left join run r on r.chat_id = c.id
	where c.id = new.chat_id and (new.upload_project_id is null or new.upload_project_id = c.project_id);
	select raise(abort, 'Attachment does not belong to its message and project') where changes() = 0;

	insert into file_version (file_id, number, original_name, original_key, content_type, size,
		author_member_id, author_bot_id, created_at)
	select id, 1, new.name,
		case when new.upload_project_id is null then 'chats/' || new.chat_id || '/files/' || id
			else 'attachments/' || id end,
		new.content_type, new.size, created_by_member_id, created_by_bot_id, created_at
	from file where id = new.id;
end`,
	),
	`create trigger if not exists project_upload_blob_deletion
after delete on chat_file
when old.message_id is null and not exists(select 1 from file where id = old.id)
begin
	insert into blob_deletion(prefix)
	values (case when old.upload_project_id is null then 'chats/' || old.chat_id || '/files/' || old.id
		else 'attachments/' || old.id end);
end`,
	`create trigger if not exists original_blob_deletion
after delete on file_version when old.original_key is not null
begin
	insert into blob_deletion(prefix) values (old.original_key);
	delete from chat_file where id = old.file_id;
end`,
	// A deleted chat may still contain originals belonging to the project.
	`create trigger if not exists tool_call_long_result_blob_deletion
after delete on tool_call_long_result
begin
	insert into blob_deletion(prefix) values ('chats/' || old.chat_id || '/files/' || old.id);
end`,
];

/**
 * Triggers keeping what every route that writes a table must keep, whatever
 * deletes or inserts the row: a statement of the code's, or a cascade.
 */
const HANDLE_TRIGGERS = [
	...[
		"insert",
		"update of handle, visibility, created_by_id, deleted, workspace_id, system_bot_key",
	].map(
		(
			change,
		) => `create trigger if not exists bot_handle_${change === "insert" ? "insert" : "update"}
before ${change} on bot
when new.system_bot_key is null and not new.deleted and (
	new.handle in (${RESERVED_HANDLES_SQL})
	or exists (select 1 from member_handle where workspace_id=new.workspace_id and handle=new.handle)
	or exists (select 1 from bot b where b.workspace_id=new.workspace_id and b.handle=new.handle
		and b.id <> new.id and b.system_bot_key is null and not b.deleted
		and (b.visibility = 'personal') <> (new.visibility = 'personal'))
)
begin
	select raise(abort, 'UNIQUE constraint failed: bot.workspace_id, bot.handle');
end`,
	),
	`create trigger if not exists bot_handle_changed
after update of handle, deleted on bot
when new.system_bot_key is null and not new.deleted and (old.deleted or old.handle <> new.handle)
begin
	update bot set handle_since = ${NOW_MILLISECONDS} where id = new.id;
end`,
];

const TRIGGERS = [
	...HANDLE_TRIGGERS,
	// A chat goes with its kind row, however that is deleted; the kind row goes
	// with its chat by its foreign key.
	...Object.values(CHAT_KIND_TABLES).map(
		(table) => `create trigger if not exists "${table}_chat_deletion"
after delete on "${table}"
begin
	delete from "chat" where "id" = old."chat_id";
end`,
	),

	...UPLOAD_TRIGGERS,

	// A written file keeps its versions under `files/<id>`.
	`create trigger if not exists "file_blob_deletion"
after delete on "file"
begin
	insert into "blob_deletion" ("prefix") values ('files/' || old."id");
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
	// made, with itself as its default and only bot. Its name, slug and visibility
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

	// A member's streams and desktop viewers end with the session they were
	// opened with: deleting a session, however it goes (signing out, revoking
	// it, resetting a password, or with its member), stores `session.ended` on
	// the member's stream in the same transaction.
	`create trigger if not exists "session_ended"
after delete on "session"
begin
	insert into "event" ("stream", "type", "payload")
	values (
		'member:' || old."user_id",
		'session.ended',
		json_object('v', 1, 'type', 'session.ended', 'sessionId', old."id")
	);
end`,
];

/**
 * What a bot's `search_history` and the workspace search match messages
 * against: complete messages only, as a reply being written rewrites its
 * content every second. `message_search` matches stemmed words, so "hotels"
 * finds "hotel"; `message_search_trigram` matches substrings of three
 * characters or more, in any script, including languages written without
 * spaces. Both use `message_search_row`'s rowid, which VACUUM keeps, unlike
 * `message`'s own. The indexes share the message text through a view
 * instead of storing another copy in each index.
 */
const MESSAGE_SEARCH = [
	`create table if not exists "message_search_row" (
	"rowid" integer primary key,
	"message_id" text not null unique
)`,
	`create view if not exists "complete_message_text" as
	select r."rowid" as "rowid", m."content" as "content"
	from "message_search_row" r join "message" m on m."id" = r."message_id"`,
	`create virtual table if not exists "message_search" using fts5(
	"content",
	content='complete_message_text', content_rowid='rowid',
	tokenize = 'porter unicode61 remove_diacritics 2'
)`,
	`create virtual table if not exists "message_search_trigram" using fts5(
	"content",
	content='complete_message_text', content_rowid='rowid',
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
	// The message may have changed or gone. FTS5 needs its original text
	// to remove the postings from an external-content index.
	return `insert into "message_search" ("message_search", "rowid", "content")
	select 'delete', "rowid", ${row}."content" from "message_search_row" where "message_id" = ${row}."id";
	insert into "message_search_trigram" ("message_search_trigram", "rowid", "content")
	select 'delete', "rowid", ${row}."content" from "message_search_row" where "message_id" = ${row}."id";
	delete from "message_search_row" where "message_id" = ${row}."id";`;
}

/**
 * The statements that record the layout's version and the workspace the
 * database holds: `workspaceId`, validated and in lowercase, or null for a
 * database that holds none.
 */
function schemaRecord(workspaceId: string | undefined): string[] {
	return [
		`create table if not exists "${SCHEMA_TABLE}" (
	"id" integer primary key check ("id" = 1),
	"version" integer not null,
	"workspace_id" text
)`,
		`insert into "${SCHEMA_TABLE}" ("id", "version", "workspace_id")
values (1, ${BOOTSTRAP_VERSION}, ${workspaceId === undefined ? "null" : `'${workspaceId}'`})
on conflict ("id") do nothing`,
	];
}

/**
 * The SQLite statements that make every table, index, view and trigger the
 * schema has, for `exec` as one script: each is skipped if what it makes
 * exists, so it may run on every start. It holds no `begin` or `commit`, so
 * the caller decides the transaction. Before running it on a database that
 * has a `sugabots_schema` row, check that row's version is
 * {@link BOOTSTRAP_VERSION}: this makes nothing that already exists again,
 * so it doesn't change a database made at another version.
 *
 * With `workspaceId`, the database holds that workspace, and every id it
 * mints ends with its workspace key. Throws unless `workspaceId` is a UUID.
 */
export function bootstrapSql(workspaceId?: string): string {
	const scope = workspaceScope(workspaceId);
	return `${[
		...schemaRecord(scope),
		...schemaDdl(schema, TABLE_ADDITIONS, scope),
		// Satisfying the deferred foreign key on each kind insert would scan
		// every chat. Only the chat of this kind has a non-null reference.
		...Object.keys(CHAT_KIND_TABLES).map(
			(kind) =>
				`create index if not exists "chat_${kind}_kind_idx" on "chat" ("${kind}_kind_row") where "${kind}_kind_row" is not null`,
		),
		...MESSAGE_SEARCH,
		...TRIGGERS,
	].join(";\n\n")};\n`;
}

/**
 * Opens the database in `storage` for the workspace `workspaceId`, or, without
 * one, as a database that holds no workspace, such as the directory. A new
 * database is installed atomically, its version and workspace recorded
 * first. Check the scope and version before making any changes. Upgrade a
 * supported older version in one transaction before serving requests.
 */
export function initialize(
	storage: DurableObjectStorage,
	workspaceId?: string,
	localSchema?: { install: string; upgradeTo7?: readonly string[]; upgradeTo8?: readonly string[] },
) {
	const scope = workspaceScope(workspaceId);
	const db = storage.sql;
	const installed = db
		.exec(`select 1 from sqlite_schema where type='table' and name='${SCHEMA_TABLE}' limit 1`)
		.toArray();
	if (installed.length === 0) {
		const script = bootstrapSql(scope) + (localSchema?.install ?? "");
		storage.transactionSync(() => db.exec(script).toArray());
		return;
	}
	const { version, workspace_id: held } = db
		.exec<{ version: number; workspace_id: string | null }>(
			`select version, workspace_id from "${SCHEMA_TABLE}" where id=1`,
		)
		.one();
	if (held !== (scope ?? null))
		throw new Error(
			`This database holds ${describeScope(held ?? undefined)}, not ${describeScope(scope)}.`,
		);
	if (version === BOOTSTRAP_VERSION) return;
	if (version !== 5 && version !== 6 && version !== 7 && version !== 8) {
		throw new Error(
			`Sugabots database version ${version} is incompatible with this server (expected ${BOOTSTRAP_VERSION}).`,
		);
	}
	storage.transactionSync(() => {
		if (version === 5) {
			// A missing marker cannot prove that a connector write was never sent.
			db.exec("alter table tool_call add column connector_write_dispatched integer");
		}
		if (version < 7) {
			db.exec("alter table project_member add column pin_position integer");
			db.exec("alter table pinned_bot add column pin_position integer not null default 0");
			// Existing bot pins start in the order the sidebar displayed them.
			db.exec(`with ordered as (
			select p.member_id, p.bot_id,
				row_number() over (partition by p.workspace_id, p.member_id order by b.name, p.bot_id) - 1 as position
			from pinned_bot p join bot b on b.id = p.bot_id
		)
		update pinned_bot as p set pin_position = ordered.position
		from ordered where p.member_id = ordered.member_id and p.bot_id = ordered.bot_id`);
			for (const statement of localSchema?.upgradeTo7 ?? []) db.exec(statement);
		}
		if (version < 8) {
			db.exec("alter table bot add column access_revision integer not null default 0");
			db.exec("alter table project add column direct_chat_access text");
			db.exec("alter table automation add column project_access text");
			db.exec("alter table automation add column target_bot_id text references bot(id)");
			db.exec("alter table message add column time_zone text");
			db.exec("alter table file_version add column original_key text");
			db.exec(`alter table file_version add column original_name text constraint file_version_original_valid check (
			(original_key is null and original_name is null) or (number=1 and original_key is not null and original_name is not null))`);
			db.exec("drop trigger if exists chat_blob_deletion");
			db.exec("drop trigger if exists tool_call_long_result_blob_deletion");
			db.exec("drop trigger if exists project_upload_blob_deletion");
			for (const trigger of UPLOAD_TRIGGERS) db.exec(trigger);
			db.exec("update chat_file set message_id=message_id where message_id is not null");
			db.exec(KEEP_ACTIVE_CALENDARS);
			for (const statement of localSchema?.upgradeTo8 ?? []) db.exec(statement);
			db.exec("alter table workspace drop column time_zone");
		}
		upgradeHandles(db);
		db.exec(`update "${SCHEMA_TABLE}" set version = ${BOOTSTRAP_VERSION} where id = 1`);
	});
}

function upgradeHandles(db: DurableObjectStorage["sql"]) {
	// Dropping bot would cascade into its projects and chats. workerd rejects
	// DROP CONSTRAINT, so retain the old column with its original checks.
	for (const index of ["bot_name_idx", "bot_handle_idx", "bot_personal_handle_idx"])
		db.exec(`drop index ${index}`);
	db.exec("alter table bot rename column visibility to visibility_before_drafts");
	db.exec(`alter table bot add column visibility text not null default 'public'
		check (visibility in ('public','private','personal','draft'))`);
	db.exec("update bot set visibility = visibility_before_drafts");
	db.exec(`alter table bot add column handle_since integer not null default 0
		check (assistant_of is null or visibility = 'personal')`);
	for (const statement of schemaDdl({ bot: schema.bot, memberHandle: schema.memberHandle }))
		db.exec(statement);

	// Include former authors, readers and automation creators. A renamed member
	// keeps their handle from here on, but we only have their current name today.
	db.exec(`create table original_handles as
		with history as (
			select c.workspace_id, h.member_id as user_id, h.created_at from (
				select chat_id, member_id, created_at from chat_participant where member_id is not null
				union all select chat_id, member_id, created_at from read_cursor
				union all select chat_id, author_member_id, created_at from message where author_member_id is not null
			) h join chat c on c.id = h.chat_id
			union all select workspace_id, created_by_id, created_at from automation where created_by_id is not null
		), identities as (
			select workspace_id, user_id, created_at, 0 as former from membership
			union all
			select workspace_id, user_id, min(created_at), 1 from history h where not exists (
				select 1 from membership m where m.workspace_id = h.workspace_id and m.user_id = h.user_id
			) group by workspace_id,user_id
		)
		select i.*, u.name, null as handle, null as base from identities i join user u on u.id=i.user_id`);
	for (const { id, name } of db
		.exec<{ id: number; name: string }>("select rowid as id, name from original_handles")
		.toArray()) {
		const handle = handleFromName(name);
		db.exec(
			"update original_handles set handle=?, base=? where rowid=?",
			handle,
			memberHandleBase(handle),
			id,
		);
	}
	db.exec("create index original_handle_idx on original_handles(workspace_id, handle)");
	// Keep existing spellings ahead of numbered replacements. Ambiguous or
	// recycled handles start now so old messages cannot address a new holder.
	db.exec(`insert into member_handle(workspace_id, user_id, handle, assigned_at)
		select h.workspace_id, h.user_id, h.handle, case when owners = 1 and not exists (
			select 1 from bot b where b.workspace_id=h.workspace_id and b.handle=h.handle and b.deleted and b.system_bot_key is null
		) then h.created_at else ${NOW_MILLISECONDS} end
		from (select *, row_number() over (partition by workspace_id,handle order by former,created_at,user_id) as rank,
			count(*) over (partition by workspace_id,handle) as owners from original_handles) h
		where rank=1 and handle=base and handle not in (${RESERVED_HANDLES_SQL}) and not exists (
			select 1 from bot b where b.workspace_id=h.workspace_id and b.handle=h.handle and not b.deleted and b.system_bot_key is null
		)`);
	db.exec(`update bot as b set handle_since = case when exists (
			select 1 from original_handles h where h.workspace_id=b.workspace_id and h.handle=b.handle
		) or exists (
			select 1 from bot p where p.workspace_id=b.workspace_id and p.handle=b.handle and p.system_bot_key is null
			and (p.deleted or (p.visibility='personal') <> (b.visibility='personal'))
		) then ${NOW_MILLISECONDS} else b.created_at end`);

	const clashes = db
		.exec<{ id: string; space: string; handle: string; creator: string | null }>(`
		select id,workspace_id as space,handle,case when visibility='personal' then created_by_id end as creator
		from bot b where not deleted and system_bot_key is null and (handle in (${RESERVED_HANDLES_SQL})
			or (visibility <> 'personal' and exists (
				select 1 from bot p where p.workspace_id=b.workspace_id and p.handle=b.handle and p.visibility='personal' and not p.deleted
			))) order by created_at,id`)
		.toArray();
	const available = `with recursive requested(space,base,creator) as (values (?,?,?)), ${AVAILABLE_HANDLE}`;
	for (const { id, space, handle, creator } of clashes) {
		db.exec(
			`update bot set handle_since=${NOW_MILLISECONDS}, handle=(${available}) where id=?`,
			space,
			handle,
			creator,
			id,
		);
	}
	const remaining = db
		.exec<{ space: string; id: string; base: string }>(`
		select workspace_id as space,user_id as id,base from original_handles h where not exists (
			select 1 from member_handle m where m.workspace_id=h.workspace_id and m.user_id=h.user_id
		) order by former,created_at,user_id`)
		.toArray();
	for (const { space, id, base } of remaining) {
		db.exec(
			`insert into member_handle(workspace_id,user_id,handle) values(?,?,(${available}))`,
			space,
			id,
			space,
			base,
			null,
		);
	}
	db.exec("drop table original_handles");
	for (const trigger of HANDLE_TRIGGERS) db.exec(trigger);
}

// Preserve the calendar of in-flight work. Materialize only the id and zone,
// since UPDATE FROM with all of these tables exceeds workerd's column limit.
const KEEP_ACTIVE_CALENDARS = `with unfinished as (
	select id, trigger_message_id, steers from turn where status in ('running', 'waiting') or retrying
), requests as (
	select payload from lane where state <> 'idle' and workflow = 'turn'
	union all select payload from lane_request where workflow = 'turn'
), in_flight as (
	select trigger_message_id as id from unfinished
	union select m.id from unfinished t join message m on m.turn_id = t.id
	union select steer.value ->> 'messageId' from unfinished t, json_each(t.steers) steer
	union select m.id from requests q join message m on m.chat_id = (q.payload ->> 'chatId')
	where m.id = (q.payload ->> 'triggerMessageId') or exists (
		select 1 from json_each(m.joined_turns) j
		where j.value ->> 'botId' = q.payload ->> 'botId'
			and j.value ->> 'triggerMessageId' = q.payload ->> 'triggerMessageId'
	)
	union select m.id from run r join message m on m.chat_id = r.chat_id
	where r.state in ('queued', 'running') and m.automation_trigger is not null
), calendars as materialized (
	select source.id, coalesce(
		(select approval_resolved_targets ->> 'routineTimeZone' from tool_call
		 where turn_id = source.turn_id and approval_status in ('pending', 'allowed')
			and approval_resolved_targets ->> 'routineTimeZone' is not null
			and approval_resolved_targets ->> 'automationRoutineId' is null
		 order by approval_asked_at desc limit 1),
		routine.settings ->> 'timezone', w.time_zone
	) as zone
	from in_flight f join message source on source.id = f.id
	join chat c on c.id = source.chat_id
	join workspace w on w.id = c.workspace_id
	left join turn t on t.id = source.turn_id
	left join run r on r.chat_id = c.id and (source.automation_trigger is not null or t.asked_by_automation)
	left join automation_trigger routine on routine.id = r.trigger_id and r.trigger_kind = 'routine'
	where r.id is null or r.trigger_kind in ('routine', 'manual')
)
update message set time_zone = calendars.zone from calendars where message.id = calendars.id`;

/** `workspaceId` in lowercase, as a database records it. Throws unless it is a UUID. */
function workspaceScope(workspaceId: string | undefined): string | undefined {
	if (workspaceId === undefined) return undefined;
	if (!Ids.isUuid(workspaceId)) throw new Error("A workspace id must be a UUID");
	return workspaceId.toLowerCase();
}

function describeScope(workspaceId: string | undefined): string {
	return workspaceId === undefined ? "no workspace" : `workspace ${workspaceId}`;
}
