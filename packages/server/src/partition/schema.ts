import type { DurableEventType } from "@sugabots/contracts";

/** Only the rows needed to list workspaces and resolve invitations leave the
 * workspace. A projection in the directory never authorizes an operation.
 * Use fixed column lists for both the trigger and its inverse. In particular
 * adding a secret to a row must never silently start copying it.
 */
export const listing = {
	workspace: ["name", "slug", "set_up_at", "deleting", "created_at", "updated_at"],
	membership: ["user_id", "role", "leaving", "created_at"],
	notification_place: [
		"member_id",
		"bot_id",
		"project_id",
		"level",
		"muted_until",
		"default_of_bot_id",
	],
	invitation: ["email", "role", "status", "inviter_id", "expires_at", "created_at"],
} as const;

function capture(table: keyof typeof listing) {
	const source = table === "notification_place" ? "notification_override" : table;
	const data = listing[table]
		.map((name) =>
			name === "default_of_bot_id"
				? "'default_of_bot_id',(select default_of_bot_id from project where id=new.project_id)"
				: `'${name}',new.${name}`,
		)
		.join(",");
	const write = `insert into directory_outbox(kind,id,data)
		values ('${table}',new.id,json_object(${data}));`;
	return `
	create trigger capture_${table}_insert after insert on ${source} begin ${write} end;
	create trigger capture_${table}_update after update on ${source} begin ${write} end;
	create trigger capture_${table}_delete after delete on ${source} begin
		insert into directory_outbox(kind,id,data) values ('${table}',old.id,null);
	end;`;
}

export const forwardedMemberEvents: readonly DurableEventType[] = [
	"notification",
	"approvals.changed",
	"pins.changed",
];

const captureMemberEvent = `
create trigger capture_member_event after insert on event
when new.stream like 'member:%' and new.type in ('${forwardedMemberEvents.join("','")}')
begin
	insert into directory_outbox(kind,id,data)
	values ('event',new.stream,json_object('at',new.created_at,'type',new.type,'payload',json(new.payload)));
end;`;

export const workspaceSchema = {
	upgradeTo8: [
		"drop trigger capture_workspace_insert",
		"drop trigger capture_workspace_update",
		"drop trigger capture_workspace_delete",
		capture("workspace"),
	],
	upgradeTo7: ["drop trigger capture_member_event", captureMemberEvent],
	install: `
create table workspace_state (
	id integer primary key check(id=1),
	installed integer not null default 0,
	send_failures integer not null default 0,
	retry_at integer not null default 0,
	through integer not null default 0
);
insert into workspace_state(id) values(1);
create table local_profile (user_id text primary key references user(id) on delete cascade, revision integer not null);
create table directory_outbox (
	seq integer primary key autoincrement,
	kind text not null,
	id text not null,
	data text
);
create trigger workspace_scope before insert on workspace
when new.id <> (select workspace_id from sugabots_schema where id=1)
or (select installed from workspace_state where id=1)
begin select raise(abort,'Wrong workspace or already provisioned'); end;
create trigger workspace_install after insert on workspace begin
	update workspace_state set installed=1 where id=1;
end;
${capture("workspace")}
${capture("membership")}
${capture("notification_place")}
${capture("invitation")}
${captureMemberEvent}
`,
};

function sendProfile(userId: string) {
	return `insert into directory_profile(user_id,revision) values(${userId},1)
		on conflict(user_id) do update set revision=revision+1;
	insert into workspace_outbox(workspace_id,user_id)
		select workspace_id,user_id from membership where user_id=${userId} and leaving=0;`;
}

/** A consumed routing key is never reused. A pending creation contains
 * everything needed to finish provisioning after a lost RPC response.
 * A rename holds its new slug until the workspace commits or rolls back.
 */
export const directorySchema = {
	install: `
create table workspace_route(
	id text primary key,
	route_key text unique not null,
	phase text not null check(phase in ('creating','active','cleaning','retired')),
	initial text,
	send_at integer,
	send_failures integer not null default 0,
	through integer not null default 0
);
create index workspace_sending on workspace_route(send_at) where send_at is not null;
create table slug_claim(
	slug text primary key, workspace_id text unique not null references workspace_route(id),
	claim_id text not null default (lower(hex(randomblob(16)))), failures integer not null default 0, retry_at integer not null
);
create index claim_retry on slug_claim(retry_at);
create table directory_profile(user_id text primary key references user(id) on delete cascade, revision integer not null);
create table notification_place(
	id text primary key,
	workspace_id text not null references workspace(id) on delete cascade,
	member_id text not null references user(id) on delete cascade,
	bot_id text, project_id text, level text, muted_until integer, default_of_bot_id text
);
create index notification_place_member on notification_place(member_id,workspace_id);
create table workspace_outbox(
	seq integer primary key autoincrement,
	workspace_id text not null,
	user_id text not null,
	session_id text
);
create index workspace_outbox_target on workspace_outbox(workspace_id,seq);
create trigger controls_pending after insert on workspace_outbox begin
	update workspace_route set send_at=0 where id=new.workspace_id and send_at is null;
end;
create trigger directory_user_change after update of name,email,email_verified,image on user
when old.name is not new.name or old.email is not new.email or old.email_verified is not new.email_verified or old.image is not new.image
begin ${sendProfile("new.id")} end;
create trigger directory_preferences_insert after insert on notification_settings begin ${sendProfile("new.member_id")} end;
create trigger directory_preferences_update after update on notification_settings begin ${sendProfile("new.member_id")} end;
create trigger directory_preferences_delete after delete on notification_settings begin ${sendProfile("old.member_id")} end;
create trigger directory_session_end after delete on session begin
	insert into workspace_outbox(workspace_id,user_id,session_id)
		select workspace_id,user_id,old.id from membership where user_id=old.user_id and leaving=0;
end;
create index invitation_by_address on invitation(email,expires_at) where status='pending';
`,
};
