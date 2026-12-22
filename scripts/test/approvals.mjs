import assert from "node:assert/strict";
import { eventually } from "./standalone.mjs";

async function askToStartChat({ json }, { projectPath, space }) {
	const { chat } = await json(
		`${projectPath}/chats`,
		{ retryKey: crypto.randomUUID(), message: "Plan a hike tomorrow" },
		201,
	);
	const approvals = () => json(`${space}/chats/approvals`);
	const waiting = await eventually(approvals, (list) => list.waiting.length, "start_chat approval");
	const { call } = waiting.waiting[0];
	assert.equal(call.tool, "start_chat");
	assert.equal(call.status, "awaiting_approval");
	return { path: `/chats/${chat.id}`, call, approvals };
}

async function checkWithdrawal(member, { path, call, approvals }) {
	assert.deepEqual((await approvals()).waiting, []);
	const stale = await member.send(`/tool-calls/${call.id}/approval`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ approvalId: call.approval.id, decision: "allow_once" }),
	});
	assert.ok([404, 409].includes(stale.status));
	assert.ok(
		["ToolApprovalConflict", "ToolApprovalNotFound"].includes((await stale.json()).error?._tag),
	);
	const cancelled = await eventually(
		() => member.json(path),
		(item) => item.messages.at(-1)?.status === "cancelled",
		"withdrawal after restart",
	);
	return cancelled.messages.at(-1);
}

export async function checkInterruptedApproval(server, installation, model) {
	const { owner, json } = installation;
	const waiting = await askToStartChat(owner, installation);
	const [paused] = (await json(waiting.path)).permissions.interruptTurns;
	assert.ok(paused);
	const asked = model.requests.length;
	await json(`${waiting.path}/turns/${paused.turnId}/interrupt`, {}, 202);
	await server.stop("SIGKILL");
	await server.start();
	const cancelled = await checkWithdrawal(owner, waiting);
	assert.equal(cancelled.id, paused.replyId);
	assert.equal(model.requests.length, asked);
	await json(
		`${waiting.path}/messages`,
		{ retryKey: crypto.randomUUID(), message: "Give me a tip instead" },
		201,
	);
	await eventually(
		() => json(waiting.path),
		(item) => item.messages.at(-1)?.content === "Ready for the trail.",
		"turn after a cancelled approval",
	);
	assert.equal(model.requests.length, asked + 1);
	console.log(
		"Withdrew a pending approval, rejected a stale decision after SIGKILL and reused the bot's lane",
	);
}

export async function checkRevokedApproval(server, installation, model, contributor, memberId) {
	const { json, projectPath } = installation;
	const waiting = await askToStartChat(contributor, installation);
	const asked = model.requests.length;
	const before = await json(`${projectPath}/chats`);
	await server.stop("SIGKILL");
	await server.start();
	assert.deepEqual((await waiting.approvals()).waiting[0].call, waiting.call);
	await json(`${projectPath}/members/${memberId}`, undefined, 204, "DELETE");
	await server.stop("SIGKILL");
	await server.start();
	await contributor.json(waiting.path, undefined, 404);
	assert.deepEqual((await waiting.approvals()).waiting, []);
	// Rejoining restores access to the chat. A late decision on the old
	// approval must still be refused even though the member can send again.
	await json(`${projectPath}/members`, { memberId }, 204);
	await checkWithdrawal(contributor, waiting);
	assert.equal((await json(`${projectPath}/chats`)).chats.length, before.chats.length);
	assert.equal(model.requests.length, asked);
	console.log("Removal withdrew a durable approval across SIGKILL and rejoining kept it withdrawn");
}
