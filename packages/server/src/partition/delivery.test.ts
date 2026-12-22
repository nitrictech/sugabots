import { DatabaseSync } from "node:sqlite";
import { streamEvent, userStream } from "@sugabots/contracts";
import { bootstrapSql } from "@sugabots/core/database/bootstrap";
import { workspaceKey } from "@sugabots/core/ids/ids";
import { testStorage } from "@sugabots/workflow/sqlite-storage.test-support";
import { expect, it, onTestFinished } from "vitest";
import { appendEvent } from "./identity.ts";
import { applyChanges, type Change, reserveWorkspace, resolveWorkspace } from "./listing.ts";
import { batchSize } from "./protocol.ts";
import { directorySchema, workspaceSchema } from "./schema.ts";
import { WorkspaceState } from "./workspace.ts";

const id = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";
const memberId = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5e";
const creation = { ownerId: memberId, details: { name: "North", slug: "north" } };

// Give the sender and recipient independent transactions and their real triggers.
function database(workspaceId?: string) {
	const db = new DatabaseSync(":memory:");
	onTestFinished(() => db.close());
	db.exec(bootstrapSql(workspaceId) + (workspaceId ? workspaceSchema : directorySchema).install);
	return testStorage(db);
}

function provision() {
	const directory = database();
	const workspace = database(id);
	expect(reserveWorkspace(directory, creation, () => id, 0)).toBe(id);
	workspace.sql.exec(
		"insert into workspace(id,name,slug) values(?,?,?)",
		id,
		creation.details.name,
		creation.details.slug,
	);
	const approval = () =>
		appendEvent(
			workspace.sql,
			userStream(memberId),
			streamEvent("approvals.changed", { toolCallId: crypto.randomUUID() }),
		);
	const changes = () =>
		workspace.sql.exec<Change>("select * from directory_outbox order by seq").toArray();
	const address = { kind: "key", key: workspaceKey(id) } as const;
	return { directory, workspace, approval, changes, address };
}

it("keeps a retired workspace key unusable even after its slug becomes available", () => {
	const { directory, workspace, changes, address } = provision();
	expect(resolveWorkspace(directory.sql, address)).toBeUndefined();
	applyChanges(directory, id, changes());
	expect(resolveWorkspace(directory.sql, address)).toBe(id);
	workspace.sql.exec("delete from workspace where id=?", id);
	applyChanges(directory, id, changes());
	directory.sql.exec("update workspace_route set phase='retired' where id=?", id);
	const collision = "0190a1b2-c3d4-7e5f-8a9b-0c1e2e3f4a5b";
	const fresh = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5c";
	let candidate = 0;
	expect(
		reserveWorkspace(directory, creation, () => (candidate++ === 0 ? collision : fresh), 0),
	).toBe(fresh);
	expect(resolveWorkspace(directory.sql, address)).toBeUndefined();
});

it("rolls back the listing, cursor and member events together on a gap, then accepts an overlapping retry once", () => {
	const { directory, changes, approval, address } = provision();
	approval();
	approval();
	approval();
	const log = changes();
	expect(log).toHaveLength(4);
	expect(() =>
		applyChanges(
			directory,
			id,
			log.filter((row) => row.seq !== 3),
		),
	).toThrow(/Missing workspace changes/);
	expect(resolveWorkspace(directory.sql, address)).toBeUndefined();
	expect(directory.sql.exec("select seq from event").toArray()).toEqual([]);
	expect(applyChanges(directory, id, log.slice(0, 3)).events).toHaveLength(2);
	expect(applyChanges(directory, id, log.slice(1))).toMatchObject({
		through: 4,
		events: [{ seq: 3 }],
	});
	expect(applyChanges(directory, id, log)).toEqual({ through: 4, events: [] });
	expect(resolveWorkspace(directory.sql, address)).toBe(id);
	expect(directory.sql.exec("select seq from event").toArray()).toHaveLength(3);
});

it("drains a backlog across batches without skipping an event committed during an acknowledgment", async () => {
	const { directory, workspace, changes, approval } = provision();
	const count = batchSize * 2;
	for (let i = 0; i < count; i++) approval();
	const state = new WorkspaceState(id, workspace, () => ({
		sessionExpiry: async () => undefined,
		reserveSlug: async () => false,
		receive: async (source, batch) => {
			const { through } = applyChanges(directory, source, batch);
			if (through === batchSize) approval();
			return through;
		},
	}));
	await state.flush();
	expect(changes()).toHaveLength(1);
	expect(state.nextDelivery).not.toBeNull();
	await state.flush();
	expect(state.nextDelivery).toBeNull();
	expect(directory.sql.exec("select seq from event").toArray()).toHaveLength(count + 1);
});

it("accepts a repeated session end once even when other workspaces use intervening sequence numbers", () => {
	const workspace = database(id);
	const state = new WorkspaceState(id, workspace, () => {
		throw new Error("Unexpected directory call");
	});
	const earlier = { seq: 3, memberId, sessionId: crypto.randomUUID() };
	const later = { seq: 15, memberId, sessionId: crypto.randomUUID() };
	expect(state.receive([earlier]).events).toHaveLength(1);
	expect(state.receive([earlier, later])).toMatchObject({
		through: 15,
		events: [{ event: { sessionId: later.sessionId } }],
	});
	expect(state.receive([earlier, later])).toEqual({ through: 15, events: [] });
});
