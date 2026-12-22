import assert from "node:assert/strict";
import { cp } from "node:fs/promises";
import { join } from "node:path";
import { checkInterruptedApproval, checkRevokedApproval } from "./test/approvals.mjs";
import { checkAutomations } from "./test/automations.mjs";
import { checkDelivery } from "./test/delivery.mjs";
import { follow, memberReplay, memberStream } from "./test/events.mjs";
import { checkIdle } from "./test/idle.mjs";
import { checkIngress, checkPage } from "./test/ingress.mjs";
import { checkDownloads, client, createProject } from "./test/installation.mjs";
import { checkLiveEditing } from "./test/live.mjs";
import { checkLongChat } from "./test/long-chat.mjs";
import { checkConnector } from "./test/mcp.mjs";
import { modelProvider } from "./test/model.mjs";
import { checkPartitions } from "./test/partitions.mjs";
import { eventually, standalone } from "./test/standalone.mjs";
import { checkWorkspaces } from "./test/workspaces.mjs";

const multi = await standalone({ signupMode: "closed" });
try {
	await multi.start();
	const expected = await checkWorkspaces(multi.origin);
	await multi.stop();
	checkPartitions(multi.directory, { expected });
	console.log(
		"Isolated workspace databases, no session credentials outside the directory, and no extra databases from probes",
	);
} finally {
	await multi.close();
}

const server = await standalone();
const model = await modelProvider();
const { origin } = server;
try {
	await server.start();
	await checkIngress(origin);
	const installation = await createProject(origin, model);
	const { owner, json, space, projectPath } = installation;
	const member = await memberStream(owner);
	const brief = { retryKey: crypto.randomUUID(), message: "Plan a hike" };
	const { chat } = await json(`${projectPath}/chats`, brief, 201);
	const path = `/chats/${chat.id}`;
	const snapshot = () => json(path);
	const approvals = () => json(`${space}/chats/approvals`);
	const pending = await eventually(approvals, (list) => list.waiting.length, "start_chat approval");
	const { call } = pending.waiting[0];
	assert.equal(call.tool, "start_chat");
	assert.equal(call.status, "awaiting_approval");
	const aboutCall = ({ event }) =>
		event.type === "approvals.changed" && event.toolCallId === call.id;
	const notice = ({ event }) =>
		event.type === "notification" && event.tag === `approval:${call.id}`;
	await eventually(
		() => member.events,
		(events) => events.some(notice),
		"approval notification",
	);
	await member.close();
	assert.equal(member.events.filter(aboutCall).length, 1);
	assert.equal(member.events.filter(notice).length, 1);
	assert.equal((await json(`${projectPath}/chats`, brief, 201)).chat.id, chat.id);
	assert.equal(model.requests.length, 1);
	await server.stop("SIGKILL");
	await server.start();
	assert.deepEqual((await approvals()).waiting[0].call, call);
	const pendingReplay = await memberReplay(owner, member.cursor);
	assert.deepEqual(pendingReplay.filter(aboutCall), member.events.filter(aboutCall));
	assert.deepEqual(pendingReplay.filter(notice), member.events.filter(notice));
	const decide = () =>
		owner.send(`/tool-calls/${call.id}/approval`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ approvalId: call.approval.id, decision: "allow_once" }),
		});
	const decisions = await Promise.all(Array.from({ length: 8 }, decide));
	const statuses = decisions.map((r) => r.status);
	assert.equal(statuses.filter((status) => status === 202).length, 1);
	for (const response of decisions) {
		if (response.status === 202) continue;
		const problem = await response.json();
		// A decision is either in conflict or has already left the approval list.
		assert.ok(
			["ToolApprovalConflict", "ToolApprovalNotFound"].includes(problem.error?._tag),
			JSON.stringify(problem),
		);
		assert.equal(response.status, problem.error._tag === "ToolApprovalConflict" ? 409 : 404);
	}
	const complete = (item) => item.messages.at(-1)?.status === "complete";
	const parent = await eventually(snapshot, complete, "parent reply");
	const reply = parent.messages.at(-1);
	assert.equal(reply.content, "Ready for the trail.");
	assert.equal(reply.parts[0].status, "completed");
	const childPath = `/chats/${reply.parts[0].output.chat.id}`;
	const child = await eventually(() => json(childPath), complete, "child reply");
	assert.equal(child.messages.at(-1).content, reply.content);
	assert.equal(model.requests.length, 3);
	const resolved = await memberReplay(owner, member.cursor, 2);
	assert.ok(resolved.some(aboutCall));
	assert.ok(!resolved.some(notice));
	console.log("Member replay rechecks approval status at the workspace after a restart");
	console.log(
		"A durable approval survives SIGKILL, one of eight decisions wins and both chats finish",
	);
	const search = await json(`${space}/search`, { query: "trail" });
	assert.ok(JSON.stringify(search).includes(chat.id));
	console.log("Workspace search");
	const live = await follow(owner, path);
	const messagePath = `${path}/messages`;
	const question = { retryKey: crypto.randomUUID(), message: "More tips please" };
	const sent = await Promise.all(Array.from({ length: 8 }, () => json(messagePath, question, 201)));
	for (const duplicate of sent) assert.equal(duplicate.id, sent[0].id);
	const has = (events, type) => events.some((frame) => frame.event.type === type);
	await eventually(
		() => live.events,
		(events) => has(events, "message.completed"),
		"live reply",
	);
	const created = live.events.find((frame) => frame.event.type === "message.created");
	assert.ok(created.id);
	assert.equal(live.events.filter((frame) => frame.event.type === "message.completed").length, 1);
	await live.close();
	const replay = await follow(owner, path, created.id);
	await eventually(
		() => replay.events,
		(events) => has(events, "message.completed"),
		"replayed completion",
	);
	assert.deepEqual(
		replay.events.filter((frame) => frame.event.type === "message.completed"),
		live.events.filter((frame) => frame.event.type === "message.completed"),
	);
	assert.ok(!replay.events.some((frame) => frame.id === created.id));
	await replay.close();
	await json(messagePath, question, 201);
	await json(messagePath, { ...question, message: "Wrong body" }, 409);
	assert.equal(model.requests.length, 4);
	console.log("Live message, Last-Event-ID replay and retry keys");

	await json(messagePath, { retryKey: crypto.randomUUID(), message: "Wait for cancellation" }, 201);
	await eventually(
		() => model.pending,
		(requests) => requests.length > 0,
		"pending model stream",
	);
	const writing = await snapshot();
	const [{ turnId, replyId }] = writing.permissions.interruptTurns;
	await json(`${path}/turns/${turnId}/interrupt`, {}, 202);
	model.pending.shift()();
	const interrupted = await eventually(
		snapshot,
		(item) => !item.permissions.interruptTurns.length,
		"cancellation",
	);
	const last = interrupted.messages.find((m) => m.id === replyId);
	assert.equal(last.status, "cancelled");
	assert.notEqual(last.content, "Ready for the trail.");
	console.log("Interrupted a model request in flight", last.status);
	await checkInterruptedApproval(server, installation, model);
	await checkDownloads(owner, projectPath);
	const upload = await owner.send(`${projectPath}/uploads?name=packing.txt&type=text%2Fplain`, {
		method: "POST",
		body: "Tent and boots",
		headers: { "content-type": "application/octet-stream" },
	});
	const body = await upload.text();
	assert.equal(upload.status, 201, body.slice(0, 160));
	const fileId = JSON.parse(body).id;
	const attachment = `${path}/files/${fileId}`;
	await json(
		messagePath,
		{ retryKey: crypto.randomUUID(), message: "Check this list", attachments: [fileId] },
		201,
	);
	const withAttachment = await eventually(snapshot, complete, "attached file");
	const readAttachment = async () => {
		const download = await owner.send(attachment);
		assert.equal(download.status, 200);
		assert.equal(await download.text(), "Tent and boots");
	};
	await readAttachment();
	const editor = client(origin);
	const registered = await editor.register("Jules");
	await server.verify();
	const invite = await json(
		`${space}/invitations`,
		{ email: registered.user.email, role: "member" },
		201,
	);
	await editor.json(`/invitations/${invite.id}/accept`, {});
	await editor.json(path, undefined, 404);
	await json(`${projectPath}/members`, { memberId: registered.user.id }, 204);
	await editor.json(path);
	await checkRevokedApproval(server, installation, model, editor, registered.user.id);
	await editor.json(
		`/notifications/project/${projectPath.split("/").at(-1)}/level`,
		{ level: "all" },
		204,
		"PUT",
	);
	const notices = await memberStream(editor);
	const guide = await json(
		`${projectPath}/chats`,
		{ retryKey: crypto.randomUUID(), message: "Write a guide page" },
		201,
	);
	const written = await eventually(
		() => json(`/chats/${guide.chat.id}`),
		complete,
		"HTML page reply",
	);
	const forGuide = ({ event }) => event.type === "notification" && event.chatId === guide.chat.id;
	await eventually(
		() => notices.events,
		(events) => events.some(forGuide),
		"project notification",
	);
	await notices.close();
	assert.ok((await memberReplay(editor, notices.cursor)).some(forGuide));
	const output = written.messages.at(-1).parts[0].output;
	assert.equal(output?.status, "written");
	const page = `/files/${output.fileId}/versions/${output.version}/page`;
	const checkRemoved = await checkPage(origin, (await editor.json(page)).url, editor);
	const removed = await follow(editor, path);
	await eventually(
		() => removed.events,
		(events) => has(events, "ready"),
		"editor's stream",
	);
	await checkLiveEditing(origin, projectPath, owner, editor, () =>
		json(`${projectPath}/members/${registered.user.id}`, undefined, 204, "DELETE"),
	);
	await removed.ended;
	await checkRemoved();
	assert.ok(!(await memberReplay(editor, notices.cursor, 2)).some(forGuide));
	await editor.json(page, undefined, 404);
	await editor.json(path, undefined, 404);
	await editor.json(attachment, undefined, 404);
	assert.ok(
		!JSON.stringify(await editor.json(`${space}/search`, { query: "trail" })).includes(chat.id),
	);
	console.log("Revocation removes the chat, search result, file and event stream");
	await checkConnector({ json, projectPath });
	await checkAutomations(server, { json, projectPath, space }, model);
	await server.stop();
	checkPartitions(server.directory);
	const backup = join(server.directory, "restored");
	for (const name of ["state", "files"])
		await cp(join(server.directory, name), join(backup, name), { recursive: true });
	await server.start(backup);
	await readAttachment();
	assert.equal((await snapshot()).messages.length, withAttachment.messages.length);
	await editor.json(path, undefined, 404);
	console.log(
		"Stopped-volume copy restored with file bytes, chat history, sessions and permissions",
	);
	const crashed = { retryKey: crypto.randomUUID(), message: "Crash before reply" };
	const requestsBefore = model.requests.length;
	await json(messagePath, crashed, 201);
	await eventually(
		() => model.pending,
		(requests) => requests.length > 0,
		"model waiting for crash",
	);
	await server.stop("SIGKILL");
	await server.start(backup);
	// No inbound request, even a health check, until workerd has fired
	// its durable alarm. An unacknowledged provider call can run twice.
	await eventually(
		() => model.requests,
		(calls) => calls.length >= requestsBefore + 2,
		"alarm recovery without traffic",
		50_000,
	);
	const recovered = await eventually(snapshot, complete, "reply after crash");
	assert.equal(recovered.messages.length, withAttachment.messages.length + 2);
	assert.equal(recovered.messages.at(-1).content, "Ready for the trail.");
	assert.equal(model.requests.length, requestsBefore + 2);
	console.log(
		"Without any incoming request the alarm recovered an interrupted execution and committed one reply",
	);
	await checkLongChat(installation, model);
	const signedOut = await follow(owner, path);
	await json("/auth/sign-out", {});
	await signedOut.ended;
	await json("/me", undefined, 401);
	await json(path, undefined, 401);
	console.log("Revoked cookie and open stream");
} catch (error) {
	console.error(server.log().slice(-3200));
	throw error;
} finally {
	await server.close();
	model.close();
}

await checkDelivery();
await checkIdle();
