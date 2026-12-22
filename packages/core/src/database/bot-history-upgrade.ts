import { PgClient } from "@effect/sql-pg";
import { sql } from "drizzle-orm";
import { makeWithDefaults } from "drizzle-orm/effect-postgres";
import { Effect } from "effect";
import { membersReachingProject } from "../authorization/access.ts";
import { migrationError } from "./errors.ts";
import { applyMigrations } from "./migrations.ts";

/** Run with writers stopped. The schema, journal and conversion commit together. */
export const upgradeInstallation = Effect.gen(function* () {
	const client = yield* PgClient.PgClient;
	yield* client.withTransaction(
		Effect.gen(function* () {
			yield* applyMigrations;
			const [checkpoint] =
				yield* client`select to_regclass('public.pending_bot_history_upgrade') is not null as pending`;
			if (!checkpoint?.pending) return;
			yield* migrateBotHistories();
			yield* client`drop table pending_bot_history_upgrade`;
		}),
	);
}).pipe(Effect.mapError(migrationError), Effect.orDie);

/** A workspace selection scopes rehearsals to their own fixtures. */
export const migrateBotHistories = Effect.fn("migrateBotHistories")(function* (
	workspaceId?: string,
) {
	const client = yield* PgClient.PgClient;
	const db = yield* makeWithDefaults();
	yield* client.withTransaction(
		Effect.gen(function* () {
			yield* client`lock table workspace, membership, bot, bot_member, project, project_member,
 project_bot, project_bot_connector, connector, computer, project_allowed_host,
 automation, automation_trigger, run, turn, tool_call, project_chat, file, chat_file,
 notification_override in share row exclusive mode`;
			yield* db.execute(sql`create temp table scope on commit drop as select id from workspace
 ${workspaceId ? sql`where id = ${workspaceId}::uuid` : sql``}`);
			// Installations predating first-message attachments have no project uploads.
			const [uploads] = yield* client`select exists (
				select from pg_attribute where attrelid = 'chat_file'::regclass
				and attname = 'upload_project_id' and not attisdropped
			) as supported`;
			const hasUploads = uploads?.supported
				? sql`exists (select from chat_file where upload_project_id=p.id)`
				: sql`false`;
			// Skip only the empty placeholder created for each bot by the database trigger.
			yield* db.execute(sql`create temp table history on commit drop as
 select p.workspace_id, p.id as project_id, b.id as bot_id, b.visibility,
 b.created_by_id, b.deleted, b.assistant_of, p.deleting or w.deleting as deleting,
 array(select member_id from (${membersReachingProject(sql`p.id`)}) readers order by member_id) as readers
 from project p join bot b on b.id=p.default_of_bot_id and b.workspace_id=p.workspace_id
 join workspace w on w.id=p.workspace_id join scope s on s.id=w.id
 where p.personal_member_id is null and b.system_bot_key is null
 and (exists (select from project_chat where project_id=p.id)
 or exists (select from file where project_id=p.id)
 or ${hasUploads}
 or exists (select from automation where project_id=p.id)
 or exists (select from connector where project_id=p.id)
 or exists (select from computer where project_id=p.id)
 or exists (select from project_allowed_host where project_id=p.id)
 or exists (select from notification_override where project_id=p.id)
 or exists (select from project_member where project_id=p.id)
 or exists (select from project_bot where project_id=p.id and bot_id<>b.id)
 or exists (select from project_bot_connector where project_id=p.id)
 or exists (select from tool_call where approval_computer_project_id=p.id)
 or p.description is not null or p.color is not null
 or (b.visibility='private' and exists (select from project_bot where bot_id=b.id and project_id<>p.id)))`);
			yield* client`create temp table destination on commit drop as
 select h.*, (select m.user_id from membership m
 where m.workspace_id=h.workspace_id and m.user_id=any(h.readers)
 and h.visibility<>'personal' and m.role<>'viewer'
 and (m.user_id=h.created_by_id or m.role in ('owner','admin'))
 order by (m.user_id=h.created_by_id) desc nulls last, (m.role='owner') desc,m.user_id limit 1) as manager_id,
 array(select pb.project_id from project_bot pb where h.visibility='private' and pb.bot_id=h.bot_id order by pb.project_id) as detach
 from history h`;
			// Log only IDs and remediation steps. Don't silently transfer a credential or replay work.
			yield* client`do $$
 declare problems text;
 begin
 select string_agg(reason, E'\n') into problems from (
 select format('workspace=%s bot=%s project=%s %s',d.workspace_id,d.bot_id,d.project_id,problem.reason) as reason
 from destination d cross join lateral (
 select 'resolve pending deletion or departure' where d.deleted or d.deleting or d.assistant_of is not null
 or exists (select from membership where workspace_id=d.workspace_id and leaving)
 union all select 'verify personal creator' where d.visibility='personal' and d.created_by_id is null
 union all select 'resolve duplicate direct history' where d.visibility='personal' and exists (
 select from project where default_of_bot_id=d.bot_id and personal_member_id=d.created_by_id)
 union all select 'review missing eligible Manager' where d.visibility<>'personal' and d.manager_id is null
 union all select 'review restricted placement in a direct or deleting project' where exists (
 select from project where id=any(d.detach) and id<>d.project_id and (default_of_bot_id is not null or deleting))
 union all select 'review unexpected membership or placement' where
 exists (select from project_member where project_id=d.project_id)
 or exists (select from project_bot where project_id=d.project_id and bot_id<>d.bot_id)
 or not exists (select from project_bot where project_id=d.project_id and bot_id=d.bot_id)
 ) problem(reason)
 union all select 'drain run '||id from run where workspace_id in (select id from scope) and state in ('running','queued')
 union all select 'reconcile turn '||t.id from turn t join bot b on t.bot_id=b.id
 where b.workspace_id in (select id from scope) and t.status in ('running','waiting')
 union all select 'reconcile pending approval '||tc.id from tool_call tc
 join turn t on t.id=tc.turn_id join bot b on t.bot_id=b.id
 where b.workspace_id in (select id from scope) and tc.approval_status='pending'
 ) blockers;
 if problems is not null then raise exception 'Bot history upgrade blocked: %',problems; end if;
 end $$`;
			// Record the old addresses before detaching bots. A helper may use a borrowed
			// connector, so hold every enabled automation in a borrowing project.
			yield* client`insert into connector_reconnection
				(workspace_id, project_id, source_project_id, connector_id, bot_id, paused_automation_ids)
				select l.workspace_id, l.project_id, c.project_id, c.id, l.bot_id,
					array(select a.id from automation a
						where a.project_id = l.project_id and a.state = 'enabled' and a.deleted_at is null order by a.id)
				from project_bot_connector l join connector c on c.id = l.connector_id
				where l.workspace_id in (select id from scope)`;
			// Check both references independently. Missing sources also require review.
			yield* client`insert into connector_reconnection
				(workspace_id, project_id, source_project_id, connector_id, trigger_id, paused_automation_ids)
				select a.workspace_id, a.project_id, c.project_id, c.id, t.id,
					case when a.state = 'enabled' and a.deleted_at is null then array[a.id] else '{}'::uuid[] end
				from automation_trigger t join automation a on a.id = t.automation_id
				cross join lateral (select t.migrated_github_connector_id::text as id
					union select t.settings->>'connectorId') source
				left join connector c on c.id::text = source.id and c.workspace_id = a.workspace_id
				where a.workspace_id in (select id from scope) and source.id is not null
					and c.project_id is distinct from a.project_id`;
			yield* client`delete from project_bot_connector where workspace_id in (select id from scope)`;
			yield* client`update automation_trigger set migrated_github_connector_id = null
				where id in (select trigger_id from connector_reconnection where workspace_id in (select id from scope))`;
			yield* client`insert into bot_history_upgrade(workspace_id,project_id,bot_id,visibility,manager_id,personal_member_id,reader_ids,detached_project_ids,paused_automation_ids)
 select d.workspace_id,d.project_id,d.bot_id,d.visibility,d.manager_id,
 case when d.visibility='personal' then d.created_by_id end,d.readers,d.detach,
 array(select a.id from automation a join project p on a.project_id=p.id
 where a.state='enabled' and a.deleted_at is null and (
 (p.lead_bot_id=d.bot_id and p.id=any(d.detach))
 or (p.id=d.project_id and d.visibility='personal' and cardinality(d.readers)=0)) order by a.id)
 from destination d`;
			yield* client`update automation set state='paused' where id in (
 select unnest(u.paused_automation_ids) from bot_history_upgrade u join history using(project_id)
 union select unnest(paused_automation_ids) from connector_reconnection where workspace_id in (select id from scope))`;
			yield* client`update automation_trigger set next_scheduled_at=null where automation_id in (
 select unnest(u.paused_automation_ids) from bot_history_upgrade u join history using(project_id)
 union select unnest(paused_automation_ids) from connector_reconnection where workspace_id in (select id from scope))`;
			yield* client`insert into project_member(workspace_id,project_id,member_id,role)
 select d.workspace_id,d.project_id,reader,case when reader=d.manager_id then 'manager' else 'contributor' end
 from destination d cross join lateral unnest(d.readers) as reader where d.visibility<>'personal'`;
			yield* client`update project p set default_of_bot_id=null,visibility='private',slug='history-'||p.id,
 lead_bot_id=case when d.visibility='public' then d.bot_id end
 from destination d where p.id=d.project_id and d.visibility<>'personal'`;
			yield* client`update project p set personal_member_id=d.created_by_id
 from destination d where p.id=d.project_id and d.visibility='personal'`;
			yield* client`update project p set lead_bot_id=null from destination d where p.id=any(d.detach) and p.lead_bot_id=d.bot_id`;
			yield* client`delete from project_bot pb using destination d where pb.bot_id=d.bot_id and pb.project_id=any(d.detach)`;
			// Keep the empty lookup used by turn admission until new and upgraded bots both retire it.
			yield* client`with placeholders as (
 insert into project(workspace_id,name,slug,visibility,created_by_id,lead_bot_id,default_of_bot_id)
 select b.workspace_id,b.name,'bot-'||b.id,'private',b.created_by_id,b.id,b.id
 from destination d join bot b on b.id=d.bot_id returning workspace_id,id,default_of_bot_id)
 insert into project_bot(workspace_id,project_id,bot_id) select workspace_id,id,default_of_bot_id from placeholders`;
			const changed = yield* db.execute(
				sql`select h.project_id from history h where h.readers is distinct from
 array(select member_id from (${membersReachingProject(sql`h.project_id`)}) readers order by member_id)`,
				"objects",
			);
			if (changed.length)
				return yield* Effect.die(new Error("Bot history readers changed. Rolling back."));
		}),
	);
});
