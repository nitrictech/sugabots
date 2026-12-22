import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { memberReplay, memberStream } from "./events.mjs";
import { createProject } from "./installation.mjs";
import { modelProvider } from "./model.mjs";
import { checkAlarmRepair, checkPartitions } from "./partitions.mjs";
import { eventually, standalone } from "./standalone.mjs";

/** Interrupt both directions of delivery. Inspect the stopped volume
 * before sending any more traffic, so a request cannot mask a lost wake. */
export async function checkDelivery() {
	const server = await standalone();
	const model = await modelProvider();
	try {
		await server.start(undefined, { interruptDelivery: true });
		const { owner, json, projectPath } = await createProject(server.origin, model);
		const create = (slug, status = 201) => json("/workspaces", { name: slug, slug }, status);
		const change = (id, slug, status = 200) =>
			json(`/workspaces/${id}`, { name: slug, slug }, status, "PATCH");
		const interrupted = await create("before");
		const rolledBack = await create("before-rollback");
		const retiring = await create("retiring");
		await json(`/workspaces/${retiring.id}`, undefined, 204, "DELETE");
		assert.equal((await create("delayed", 503)).error._tag, "WorkspaceAddressUnavailable");
		assert.equal(
			(await change(rolledBack.id, "rolled-back", 503)).error._tag,
			"WorkspaceAddressUnavailable",
		);
		await change(interrupted.id, "interrupted");
		// The directory still has "before". Reverting to it must wait for
		// the first change to be delivered or its reservation could be lost.
		await change(interrupted.id, "before", 409);
		await change(interrupted.id, "interrupted");
		await create("interrupted", 409);
		await create("rolled-back", 409);
		const live = await memberStream(owner);
		const { chat } = await json(
			`${projectPath}/chats`,
			{ message: "Plan a hike", retryKey: crypto.randomUUID() },
			201,
		);
		const approval = ({ event }) => event.type === "approvals.changed";
		await eventually(
			() => live.events,
			(events) => events.some(approval),
			"member event",
		);
		await live.close();
		await json("/me", { name: "Renamed" }, 200, "PATCH");
		await server.stop("SIGKILL");
		const before = checkPartitions(server.directory, { drained: false });
		assert.ok(before.workspaces.find((row) => row.id === interrupted.id).queue > 0);
		assert.ok(before.workspaces.find((row) => row.id.endsWith(chat.id.slice(-8))).queue > 0);
		const oneApproval = ({ type }) => type === "approvals.changed";
		assert.equal(before.directory.events.filter(oneApproval).length, 1);
		const renamed = ({ type }) => type === "member.changed";
		assert.ok(before.workspaces.some((workspace) => workspace.events.some(renamed)));
		await server.start();
		// The recovery guard and first delivery retry are thirty seconds.
		await delay(35_000);
		await server.stop();
		const after = checkPartitions(server.directory, { includeRetired: false });
		assert.equal(after.directory.active.length, 4);
		assert.equal(after.directory.events.filter(oneApproval).length, 1);
		for (const workspace of after.workspaces)
			assert.ok(workspace.events.filter(renamed).length <= 1);
		await server.start();
		const workspaces = await json("/workspaces");
		assert.deepEqual(workspaces.map((entry) => entry.slug).sort(), [
			"before-rollback",
			"delayed",
			"ember",
			"interrupted",
		]);
		await change(interrupted.id, "before");
		await create("rolled-back");
		const events = await memberReplay(owner, live.cursor);
		assert.deepEqual(events.filter(approval), live.events.filter(approval));
		const waiting = await json("/workspaces/ember/chats/approvals");
		assert.equal(waiting.waiting.length, 1);
		assert.equal(model.requests.length, 1);
		console.log(
			"After SIGKILL, alarms repaired creation, rename and lost acknowledgments in both directions without traffic",
		);
		await checkAlarmRepair(server);
	} catch (error) {
		console.error(server.log().slice(-2400));
		throw error;
	} finally {
		await server.close();
		model.close();
	}
}
if (import.meta.main) await checkDelivery();
