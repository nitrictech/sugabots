import type { DurableObjectStorage, SqlStorage } from "@cloudflare/workers-types";
import type { EventStream, WorkspaceDetails } from "@sugabots/contracts";
import type { EventOutbox } from "@sugabots/core/database/events/outbox";
import { isUuid, workspaceKey } from "@sugabots/core/ids/ids";
import type { Route } from "../workspace-route.ts";
import { appendEvent } from "./identity.ts";
import { recoveryDelayMs } from "./protocol.ts";
import { forwardedMemberEvents, listing } from "./schema.ts";

export type Address = Exclude<Route, { kind: "directory" | "unknown" }>;
export type Change = {
	seq: number;
	kind: keyof typeof listing | "event";
	id: string;
	data: string | null;
};
export type Creation = { ownerId: string; details: WorkspaceDetails };

/** No unregistered object can be woken by a guessed id or slug. */
export function resolveWorkspace(sql: SqlStorage, address: Address): string | undefined {
	switch (address.kind) {
		case "workspace":
			return isUuid(address.reference)
				? sql
						.exec<{ id: string }>(
							"select id from workspace where id=?",
							address.reference.toLowerCase(),
						)
						.toArray()[0]?.id
				: sql
						.exec<{ id: string }>("select id from workspace where slug=?", address.reference)
						.toArray()[0]?.id;
		case "key":
			return sql
				.exec<{ id: string }>(
					"select id from workspace_route where route_key=? and phase='active'",
					address.key,
				)
				.toArray()[0]?.id;
		case "invitation":
			return sql
				.exec<{ id: string }>("select workspace_id as id from invitation where id=?", address.id)
				.toArray()[0]?.id;
	}
}

/** Reserve the name and key before anyone can observe the new workspace.
 * Only receipt of the first local commit makes it discoverable.
 */
export function reserveWorkspace(
	storage: DurableObjectStorage,
	creation: Creation,
	newId: () => string,
	now: number,
) {
	const sql = storage.sql;
	return storage.transactionSync(() => {
		if (taken(sql, creation.details.slug)) return;
		// A 32-bit hint is just an address. Allocate another on collision,
		// including with the tombstone of a previously removed workspace.
		for (let attempt = 0; attempt < 16; attempt++) {
			const id = newId();
			const made = sql
				.exec(
					`insert into workspace_route(id,route_key,phase,initial)
				values(?,?,'creating',?) on conflict(route_key) do nothing returning id`,
					id,
					workspaceKey(id),
					JSON.stringify(creation),
				)
				.toArray();
			if (made.length === 0) continue;
			sql.exec(
				"insert into slug_claim(slug,workspace_id,retry_at) values(?,?,?)",
				creation.details.slug,
				id,
				now + recoveryDelayMs,
			);
			return id;
		}
		throw new Error("Could not allocate a workspace key");
	});
}

function taken(sql: SqlStorage, slug: string) {
	return (
		sql
			.exec(
				"select 1 from slug_claim where slug=? union all select 1 from workspace where slug=? limit 1",
				slug,
				slug,
			)
			.toArray().length > 0
	);
}

export function reserveRename(
	storage: DurableObjectStorage,
	id: string,
	slug: string,
	now: number,
) {
	return storage.transactionSync(() => {
		const sql = storage.sql;
		const current = sql
			.exec<{ slug: string }>("select slug from workspace where id=?", id)
			.toArray()[0];
		if (!current) return false;
		// The local name can be ahead of this listing. Until the first
		// rename is acknowledged, even moving back to the listed name
		// would race its release. Reusing the pending name is safe. Give it
		// a fresh token so a late repair cannot cancel this transaction.
		const pending = sql
			.exec<{ slug: string }>("select slug from slug_claim where workspace_id=?", id)
			.toArray()[0];
		if (pending && pending.slug !== slug) return false;
		if (!pending && current.slug === slug) return true;
		if (!pending && taken(sql, slug)) return false;
		sql.exec(
			`insert into slug_claim(slug,workspace_id,retry_at) values(?,?,?)
			on conflict(workspace_id) do update set claim_id=excluded.claim_id,retry_at=excluded.retry_at,failures=0`,
			slug,
			id,
			now + recoveryDelayMs,
		);
		return true;
	});
}

const insertListing = (table: keyof typeof listing) => {
	const columns = listing[table];
	const workspace = table === "workspace" ? "" : "workspace_id,";
	const binding = workspace ? "?," : "";
	return `insert into ${table}(id,${workspace}${columns.join(",")})
		values(?,${binding}${columns.map(() => "?").join(",")}) on conflict(id) do update set
		${columns.map((name) => `${name}=excluded.${name}`).join(",")}
		${workspace ? `where ${table}.workspace_id=excluded.workspace_id` : ""}`;
};
const inserts = {
	workspace: insertListing("workspace"),
	invitation: insertListing("invitation"),
	membership: insertListing("membership"),
	notification_place: insertListing("notification_place"),
};

/** Apply a prefix of a single workspace's log. Its high water mark and the
 * new member events commit together. An acknowledgment lost after commit
 * only makes the sender replay rows the receiver has already applied.
 */
export function applyChanges(storage: DurableObjectStorage, id: string, batch: Change[]) {
	const sql = storage.sql;
	return storage.transactionSync(() => {
		const events: EventOutbox.CommittedEvent[] = [];
		let { through, phase } = sql
			.exec<{ through: number; phase: string }>(
				"select through,phase from workspace_route where id=?",
				id,
			)
			.one();
		for (const { seq, kind, id: rowId, data } of batch) {
			if (seq <= through) continue;
			if (seq !== through + 1) throw new Error("Missing workspace changes");
			through = seq;
			if (kind === "event") {
				if (!rowId.startsWith("member:") || !data) throw new Error("Invalid member event");
				const { at, payload } = JSON.parse(data) as {
					at: number;
					payload: EventOutbox.PendingEvent["event"];
				};
				if (!forwardedMemberEvents.includes(payload.type))
					throw new Error("Unexpected member event");
				events.push(appendEvent(sql, rowId as EventStream, payload, at));
				continue;
			}
			if (kind === "workspace" && rowId !== id) throw new Error("Unrelated workspace in listing");
			if (data === null) {
				if (kind === "workspace") {
					sql.exec("delete from workspace where id=?", id);
					sql.exec("delete from slug_claim where workspace_id=?", id);
					sql.exec("delete from workspace_outbox where workspace_id=?", id);
					sql.exec("update workspace_route set send_at=null where id=?", id);
					phase = "cleaning";
				} else {
					sql.exec(`delete from ${kind} where id=? and workspace_id=?`, rowId, id);
				}
				continue;
			}
			const values = JSON.parse(data) as Record<string, string | number | null>;
			if (kind === "workspace") {
				if (phase === "cleaning" || phase === "retired")
					throw new Error("Deleted workspace cannot be reused");
				const held = sql
					.exec(
						`select 1 from slug_claim where workspace_id=? and slug=?
					union all select 1 from workspace where id=? and slug=?`,
						id,
						values.slug,
						id,
						values.slug,
					)
					.toArray();
				if (!held.length) throw new Error("Missing workspace slug reservation");
				sql.exec("delete from slug_claim where workspace_id=? and slug=?", id, values.slug);
				phase = "active";
			}
			sql.exec(
				inserts[kind],
				rowId,
				...(kind === "workspace" ? [] : [id]),
				...listing[kind].map((column) => values[column]),
			);
			if (kind === "membership" && values.leaving === 0) {
				// A preference change may have raced invitation acceptance.
				sql.exec(
					"insert into workspace_outbox(workspace_id,user_id) values(?,?)",
					id,
					values.user_id,
				);
			}
		}
		sql.exec(
			`update workspace_route set through=?,phase=?,initial=case when ?='creating' then initial end where id=?`,
			through,
			phase,
			phase,
			id,
		);
		return { through, events };
	});
}
