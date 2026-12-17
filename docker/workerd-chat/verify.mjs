import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { chatUpdateEventSchema } from "../../packages/contracts/src/events.ts";
import { Schema } from "../../packages/core/node_modules/effect/dist/index.js";
import { createEventsApi } from "../../packages/sdk/src/events.ts";

const secret = () => randomBytes(32).toString("hex");
const keys = { OWNER_KEY: secret(), MEMBER_KEY: secret(), OUTSIDER_KEY: secret() };
const work = resolve("../../.temp");
mkdirSync(work, { recursive: true });
const directory = mkdtempSync(`${work}/chat-`);
const disk = `${directory}/state`;
mkdirSync(disk);
const backup = `${directory}/backup`;
let image = "";
let container = "";
let url = "";
let chat = "";

function docker(...args) {
	const { status, stdout, stderr } = spawnSync("docker", args, {
		encoding: "utf8",
		env: { ...process.env, ...keys },
	});
	if (status !== 0) throw new Error(`docker ${args[0]} failed. ${stderr}`);
	return (args[0] === "logs" ? stdout + stderr : stdout).trim();
}

async function eventually(read, description, timeoutMs = 15000) {
	const deadline = performance.now() + timeoutMs;
	do {
		const result = await read();
		if (result) return result;
		await sleep(100);
	} while (performance.now() < deadline);
	throw new Error(`Timed out waiting for ${description}`);
}

function start(state = disk, fault = "", split = true) {
	container = docker(
		"run",
		"-d",
		"--read-only",
		"--user",
		`${process.getuid()}:${process.getgid()}`,
		"-p",
		"127.0.0.1::8080",
		"--mount",
		`type=bind,src=${state},dst=/data`,
		...Object.keys(keys).flatMap((name) => ["-e", name]),
		"-e",
		`PROOF_FAULT=${fault}`,
		"-e",
		`PROOF_SPLIT_CHATS=${split ? 1 : 0}`,
		image,
	);
	url = `http://${docker("port", container, "8080/tcp")}`;
	// No HTTP probes. A recovered alarm must run before any incoming request.
}

function stop(hard = true) {
	if (hard) docker("kill", container);
	else docker("stop", "--timeout", "5", container);
	docker("rm", container);
	container = "";
}

const logContains = (line) => eventually(() => docker("logs", container).includes(line), line);
const auth = (token) => ({ authorization: `Bearer ${token}` });

async function request(token, path, method = "GET", data, expected = 200) {
	const response = await fetch(url + path, {
		method,
		headers: auth(token),
		body: data && JSON.stringify(data),
		signal: AbortSignal.timeout(5000),
	});
	const body = await response.text();
	const codes = Array.isArray(expected) ? expected : [expected];
	assert(
		codes.includes(response.status),
		`${method} ${path} returned ${response.status}, expected ${codes}. ${body.slice(0, 190)}`,
	);
	return response.ok && body ? JSON.parse(body) : response.status;
}
const login = (key) => request(key, "/api/session", "POST");
const send = (token, message, retryKey = randomUUID(), expected = 201) =>
	request(token, `${chat}/messages`, "POST", { message, retryKey }, expected);
const decide = (token, call, decision = "allow_once", expected = 202, path = chat) =>
	request(
		token,
		`${path}/approvals`,
		"POST",
		{ toolCallId: call.id, approvalId: call.approvalId, decision },
		expected,
	);
const interrupt = (token, id, expected = 202) =>
	request(token, `${chat}/turns/${id}/interrupt`, "POST", undefined, expected);
const view = (token, path = chat) => request(token, path);
const waitTurn = (token, message, status, path = chat) =>
	eventually(async () => {
		const { turns } = await view(token, path);
		return turns.find((t) => t.message.id === message.id && t.state.status === status);
	}, `turn for ${message.id} to be ${status}`);

async function* follow(token, cursor) {
	const headers = auth(token);
	if (cursor !== undefined) headers["last-event-id"] = String(cursor);
	const response = await fetch(`${url}${chat}/events`, {
		headers,
		signal: AbortSignal.timeout(15000),
	});
	assert.equal(response.status, 200);
	const decoder = new TextDecoder();
	let buffer = "";
	for await (const bytes of response.body) {
		buffer += decoder.decode(bytes, { stream: true });
		while (buffer.includes("\n\n")) {
			const end = buffer.indexOf("\n\n");
			const frame = buffer.slice(0, end);
			buffer = buffer.slice(end + 2);
			if (frame.startsWith(":")) continue;
			const [id, data] = frame.split("\n");
			yield {
				seq: Number(id.slice(4)),
				event: Schema.decodeUnknownSync(chatUpdateEventSchema)(JSON.parse(data.slice(6))),
			};
		}
	}
}

async function through(stream, type) {
	const seen = [];
	while (true) {
		const { done, value } = await stream.next();
		assert(!done, `stream ended before ${type}`);
		seen.push(value);
		if (value.event.type === type) return seen;
	}
}

async function measureSecondChat(owner, child, layout, expectOverlap) {
	const slow = await send(owner, "slow first chat");
	await eventually(
		async () => (await view(owner)).turns.find((t) => t.message.id === slow.id && t.inFlight),
		"first chat model in flight",
	);
	const started = performance.now();
	const other = await request(
		owner,
		`${child}/messages`,
		"POST",
		{ message: "fast second chat", retryKey: randomUUID() },
		201,
	);
	const admitted = Math.round(performance.now() - started);
	const reply = await waitTurn(owner, other, "done", child);
	assert.equal(reply.reply.content, "Received fast second chat");
	const finished = Math.round(performance.now() - started);
	const first = await waitTurn(owner, slow, "done");
	assert.equal(
		Date.parse(reply.reply.finishedAt) < Date.parse(first.reply.finishedAt),
		expectOverlap,
		layout,
	);
	console.log(
		`${layout} during a slow model request. Second chat admitted in ${admitted} ms, reply seen in ${finished} ms`,
	);
}

async function exerciseWorkspace() {
	const state = `${directory}/workspace`;
	mkdirSync(state);
	start(state, "rollback-decision", false);
	await logContains("Listening on");
	const { root } = await (await fetch(`${url}/health`)).json();
	chat = `/api/chats/${root}`;
	const { token: owner } = await login(keys.OWNER_KEY);
	const { token: member, memberId } = await login(keys.MEMBER_KEY);
	const events = follow(member);
	await through(events, "ready");
	const key = randomUUID();
	const messages = await Promise.all(
		Array.from({ length: 12 }, () => send(owner, "brief records", key)),
	);
	assert.equal(new Set(messages.map((m) => m.id)).size, 1);
	const cursor = (await through(events, "tool_call.started")).at(-1).seq;
	await events.return();
	const waiting = await waitTurn(owner, messages[0], "waiting");
	const child = `/api/chats/${waiting.call.target}`;
	await decide(member, waiting.call, "allow_once", 403);
	await decide(owner, waiting.call, "allow_once", 500);
	await logContains("Simulated decision rollback");
	stop();
	start(state, "", false);
	await logContains("Listening on");
	assert.deepEqual((await view(owner)).turns, [waiting]);
	await request(owner, child, "GET", undefined, 404);
	const search = "/api/project/search?q=records";
	assert.equal((await request(owner, search)).length, 1);
	const decisions = await Promise.all(
		Array.from({ length: 8 }, () => decide(owner, waiting.call, "allow_once", [202, 409])),
	);
	assert.equal(decisions.filter((c) => c === 202).length, 1);
	const completed = await waitTurn(owner, messages[0], "done");
	assert.equal(completed.reply.content, "Started records.");
	assert.equal(completed.call.deliveries, 0);
	const brief = await view(owner, child);
	assert.equal(brief.turns.length, 1);
	const answer = await waitTurn(owner, brief.turns[0].message, "done", child);
	assert.equal(answer.reply.content, "Received records");
	assert.equal((await view(owner)).requests.length, 2);
	assert.equal((await view(owner, child)).requests.length, 1);
	await decide(owner, waiting.call, "allow_once", 404, child);
	await request(owner, `${child}/turns/${waiting.id}/interrupt`, "POST", undefined, 404);
	await send(owner, "brief changed", key, 409);
	const replay = follow(member, cursor);
	const missed = await through(replay, "turn.completed");
	await replay.return();
	assert.equal(missed.filter((e) => e.event.type === "tool_call.completed").length, 1);
	assert.deepEqual(
		missed.map((e) => e.seq),
		missed.map((_, i) => cursor + i + 1),
	);
	for (const e of missed) assert.equal(e.event.chatId, root);
	const hits = await request(member, search);
	assert.equal(hits.length, 4);
	assert.equal(hits.filter((h) => h.chatId === root).length, 2);
	assert.equal((await request(owner, `${child}/search?q=records`)).length, 2);
	console.log(
		"Workspace transaction rolled back both chats, FTS and decision together. One approval created a chat with zero RPC deliveries, scoped replay and cross-chat search passed",
	);
	await measureSecondChat(owner, child, "One workspace with immediate claims", true);
	stop(false);
	start(state, "alarm-only", false);
	await logContains("Listening on");
	await measureSecondChat(owner, child, "One workspace with only alarms", false);
	stop(false);
	start(state, "", false);
	await logContains("Listening on");
	const [long, concurrent, extra] = await Promise.all([
		send(owner, "slow extended"),
		send(member, "slow concurrent"),
		request(
			owner,
			`${child}/messages`,
			"POST",
			{ message: "overflow", retryKey: randomUUID() },
			201,
		),
	]);
	const [overdue] = await Promise.all([
		waitTurn(owner, long, "done"),
		waitTurn(member, concurrent, "done"),
		waitTurn(owner, extra, "done", child),
	]);
	assert.deepEqual(
		(await view(owner)).requests.filter((r) => r.turnId === overdue.id).map((r) => r.status),
		["finished"],
	);
	console.log(
		"Three overlapping turns finished and the request longer than the recovery interval ran once",
	);
	const slow = await send(owner, "slow resume workspace");
	const active = await eventually(
		async () => (await view(owner)).turns.find((t) => t.inFlight && t.message.id === slow.id),
		"workspace request in flight",
	);
	stop();
	// An intentionally incomplete copy tests what an operator would lose
	// by keeping only per-object databases. Never alter the original disk.
	const incomplete = `${directory}/without-index`;
	cpSync(state, incomplete, {
		recursive: true,
		filter: (path) => !path.split("/").at(-1).startsWith("metadata.sqlite"),
	});
	start(state, "", false);
	await logContains(`Reply completed ${active.id}`);
	assert.equal(
		(await waitTurn(owner, slow, "done")).reply.content,
		"Received slow resume workspace",
	);
	const abort = await send(owner, "slow workspace interrupt");
	const underway = await eventually(
		async () => (await view(owner)).turns.find((t) => t.message.id === abort.id && t.inFlight),
		"workspace interrupt",
	);
	await interrupt(owner, underway.id);
	await logContains("Model transport interrupted");
	await waitTurn(owner, abort, "cancelled");
	const pending = await waitTurn(owner, await send(member, "brief access"), "waiting");
	const removed = follow(member);
	await through(removed, "ready");
	await request(owner, `/api/project/members/${memberId}`, "DELETE", undefined, 204);
	await interrupt(owner, pending.id);
	assert((await removed.next()).done);
	await request(member, search, "GET", undefined, 404);
	await decide(member, pending.call, "allow_once", 404);
	await request(owner, `/api/chats/${pending.call.target}`, "GET", undefined, 404);
	await waitTurn(owner, pending.message, "cancelled");
	console.log(
		"Workspace recovered without a client. Revocation, stream close, search denial and interrupt passed",
	);
	stop(false);
	// The full copy already finished. The same work is overdue in this copy.
	start(incomplete, "", false);
	await logContains("Listening on");
	await sleep(4500);
	assert(!docker("logs", container).includes(`Reply completed ${active.id}`));
	const stalled = await view(owner);
	assert(stalled.turns.find((t) => t.id === active.id).inFlight);
	await logContains(`Reply completed ${active.id}`);
	await waitTurn(owner, slow, "done");
	console.log(
		"An incomplete restore without metadata.sqlite stalled until the workspace was opened",
	);
	stop(false);
}

async function exerciseSplitChats() {
	start();
	const { root } = await eventually(
		() =>
			fetch(`${url}/health`)
				.then((r) => r.json())
				.catch(() => false),
		"workerd",
	);
	chat = `/api/chats/${root}`;
	await request(secret(), "/api/session", "POST", undefined, 401);
	const { token: owner } = await login(keys.OWNER_KEY);
	const { token: member, memberId } = await login(keys.MEMBER_KEY);
	const { token: outsider } = await login(keys.OUTSIDER_KEY);
	await request(outsider, chat, "GET", undefined, 404);
	await request(outsider, `${chat}/events`, "GET", undefined, 404);
	await send(owner, " ", randomUUID(), 400);
	await send(owner, "changed", "invalid", 400);
	const live = follow(member);
	const [{ seq }] = await through(live, "ready");
	const sdk = createEventsApi({
		baseUrl: `${url}/api`,
		fetch: (input, init) =>
			fetch(input, {
				...init,
				headers: { ...init.headers, ...auth(owner) },
				signal: AbortSignal.any([init.signal, AbortSignal.timeout(10000)]),
			}),
	}).chat(root);
	const iterator = sdk[Symbol.asyncIterator]();
	assert.equal((await iterator.next()).value.type, "ready");
	const key = randomUUID();
	const sent = await Promise.all(
		Array.from({ length: 12 }, () => send(owner, "brief audit invoices", key)),
	);
	assert.equal(new Set(sent.map((m) => m.id)).size, 1);
	await send(owner, "changed", key, 409);
	assert.equal((await iterator.next()).value.message.id, sent[0].id);
	sdk.close();
	await iterator.return();
	const events = await through(live, "tool_call.started");
	assert.deepEqual(
		events.map((e) => e.seq),
		events.map((_, i) => i + seq + 1),
	);
	await live.return();
	const cursor = events.at(-1).seq;
	const waiting = await waitTurn(owner, sent[0], "waiting");
	assert.equal(waiting.call.id, events.at(-1).event.toolCall.id);
	assert.equal(waiting.call.state.approvalStatus, "pending");
	assert.equal((await view(owner)).turns.length, 1);
	await decide(member, waiting.call, "allow_once", 403);
	await decide(owner, { ...waiting.call, approvalId: randomUUID() }, "allow_once", 409);
	await interrupt(member, waiting.id, 403);
	console.log(
		"Two live streams including the SDK, one turn for 12 sends, stale and unauthorized requests refused",
	);
	stop();
	start(disk, "rollback-decision");
	await eventually(
		() =>
			fetch(`${url}/health`)
				.then((r) => r.ok)
				.catch(() => false),
		"restart",
	);
	assert.deepEqual((await view(owner)).turns[0], waiting);
	await decide(owner, waiting.call, "allow_once", 500);
	await logContains("Simulated decision rollback");
	assert.deepEqual((await view(owner)).turns[0], waiting);
	const check = follow(owner);
	assert.equal((await check.next()).value.seq, cursor);
	await check.return();
	stop();
	start(disk, "after-child");
	await logContains("Listening on");
	assert.deepEqual((await view(owner)).turns[0], waiting);
	console.log("Failed decision rolled back the turn, approval and event cursor across restart");
	const decisions = await Promise.all(
		Array.from({ length: 8 }, () => decide(owner, waiting.call, "allow_once", [202, 409])),
	);
	assert.equal(decisions.filter((code) => code === 202).length, 1);
	await decide(owner, waiting.call, "deny", 409);
	await logContains(`Brief accepted created ${waiting.call.target}`);
	const child = `/api/chats/${waiting.call.target}`;
	assert.equal((await view(owner, child)).turns.length, 1);
	assert.equal((await view(owner)).turns[0].call.state.status, "running");
	stop();
	const recovery = performance.now();
	start();
	await logContains(`Brief accepted duplicate ${waiting.call.target}`);
	await logContains(`Reply completed ${waiting.id}`);
	const recoveredMs = Math.round(performance.now() - recovery);
	const after = await view(owner);
	assert.equal(after.turns.length, 1);
	assert.equal(after.turns[0].state.status, "done");
	assert.equal(after.turns[0].reply.content, "Started audit invoices.");
	assert.equal(after.turns[0].call.state.output.chat.id, waiting.call.target);
	assert.equal(after.requests.length, 2);
	const recipient = await view(owner, child);
	assert.equal(recipient.title, "audit invoices");
	assert.equal(recipient.turns.length, 1);
	assert.equal(recipient.turns[0].reply.content, "Received audit invoices");
	assert.equal(recipient.requests.length, 1);
	assert.equal((await send(owner, "brief audit invoices", key)).id, sent[0].id);
	const replay = follow(member, cursor);
	const missed = await through(replay, "turn.completed");
	await replay.return();
	assert.deepEqual(
		missed.map((e) => e.seq),
		missed.map((_, i) => i + cursor + 1),
	);
	assert.equal(missed.filter((e) => e.event.type === "tool_call.completed").length, 1);
	assert.equal(missed.filter((e) => e.event.type === "message.completed").length, 1);
	assert.equal(missed[0].event.toolCall.approval.status, "allowed");
	const reset = follow(owner, 9999999);
	assert.equal((await reset.next()).value.event.type, "reset");
	await reset.return();
	assert.equal((await request(owner, `${chat}/search?q=invoices`)).length, 2);
	console.log(
		`Recovered lost child acknowledgment in ${recoveredMs} ms without clients, 1 of 8 decisions accepted, one child, ${missed.length} replayed events, FTS5`,
	);

	const denied = await waitTurn(owner, await send(owner, "brief denied"), "waiting");
	await decide(owner, denied.call, "deny");
	assert.equal((await waitTurn(owner, denied.message, "done")).reply.content, "No chat started.");
	await request(owner, `/api/chats/${denied.call.target}`, "GET", undefined, 404);
	const pending = await waitTurn(owner, await send(member, "brief interrupt"), "waiting");
	await interrupt(owner, pending.id);
	await decide(member, pending.call, "allow_once", 409);
	const canceled = await waitTurn(member, pending.message, "cancelled");
	assert.equal(canceled.call.state.approvalClosedBecause, "botStopped");
	const slow = await send(owner, "slow interrupt");
	const running = await eventually(
		async () => (await view(owner)).turns.find((t) => t.message.id === slow.id && t.inFlight),
		"model in flight",
	);
	await interrupt(member, running.id, 403);
	await interrupt(owner, running.id);
	await interrupt(owner, running.id);
	await logContains("Model transport interrupted");
	assert.equal((await waitTurn(owner, slow, "cancelled")).reply.content, "");
	console.log("Denial, waiting interrupt, running interrupt and transport abort passed");

	const cut = await send(owner, "slow recover");
	const active = await eventually(
		async () => (await view(owner)).turns.find((t) => t.message.id === cut.id && t.inFlight),
		"model in flight",
	);
	stop();
	const restart = performance.now();
	start();
	await logContains(`Reply completed ${active.id}`);
	const resumed = await view(owner);
	assert.deepEqual(
		resumed.requests.filter((r) => r.turnId === active.id).map((r) => r.status),
		["finished", "unknown"],
	);
	assert.equal(
		resumed.turns.find((t) => t.id === active.id).reply.content,
		"Received slow recover",
	);
	assert.equal(resumed.turns.find((t) => t.id === running.id).state.status, "cancelled");
	console.log(
		`Resumed a model request after process death in ${Math.round(performance.now() - restart)} ms, one unknown attempt and one completed attempt`,
	);

	await measureSecondChat(owner, child, "Split chats", true);

	// A committed dispatch is irrevocable. An interrupt during the lost
	// acknowledgment must settle the call, without another model request.
	stop();
	start(disk, "after-child");
	await logContains("Listening on");
	const dispatched = await waitTurn(owner, await send(owner, "brief committed"), "waiting");
	await decide(owner, dispatched.call);
	await logContains(`Brief accepted created ${dispatched.call.target}`);
	await interrupt(owner, dispatched.id);
	stop();
	start();
	await logContains(`Brief accepted duplicate ${dispatched.call.target}`);
	const stopped = await waitTurn(owner, dispatched.message, "cancelled");
	assert.equal(stopped.call.state.status, "completed");
	assert.equal((await view(owner)).requests.filter((r) => r.turnId === stopped.id).length, 1);
	assert.equal((await view(owner, `/api/chats/${dispatched.call.target}`)).turns.length, 1);

	stop();
	start(disk, "expire");
	await logContains("Listening on");
	const expired = await waitTurn(owner, await send(owner, "brief expired"), "cancelled");
	assert.equal(expired.state.endRequested, "approval_expired");
	assert.equal(expired.call.state.approvalClosedBecause, "approvalExpired");
	await decide(owner, expired.call, "allow_once", 409);
	console.log("Interrupt during dispatch survived restart, approval expired on the alarm");

	stop();
	start(disk, "reject-child");
	await logContains("Listening on");
	const rejected = await waitTurn(owner, await send(owner, "brief refused"), "waiting");
	await decide(owner, rejected.call);
	await logContains(`Delivery failed ${rejected.call.id} 1`);
	const abandoned = await eventually(
		async () =>
			(await view(owner)).turns.find((t) => t.id === rejected.id && t.state.status === "failed"),
		"delivery exhaustion",
		25000,
	);
	assert.equal(abandoned.call.state.status, "failed");
	assert.equal(abandoned.call.deliveries, 3);
	const [one, two] = await Promise.all([send(owner, "first"), send(member, "second")]);
	await Promise.all([waitTurn(owner, one, "done"), waitTurn(member, two, "done")]);
	console.log(
		"Repeated RPC failure ended the turn and two concurrent messages from different members finished",
	);

	const { token: other } = await login(keys.MEMBER_KEY);
	const signedOut = follow(other);
	await through(signedOut, "ready");
	await request(other, "/api/session", "DELETE", undefined, 204);
	assert((await signedOut.next()).done);
	await request(other, chat, "GET", undefined, 401);
	const blocked = await waitTurn(member, await send(member, "brief revoked"), "waiting");
	const delayed = await request(
		member,
		`${child}/messages`,
		"POST",
		{ message: "brief delayed", retryKey: randomUUID() },
		201,
	);
	const approved = await waitTurn(member, delayed, "waiting", child);
	await decide(member, approved.call, "allow_once", 202, child);
	await logContains(`Delivery failed ${approved.call.id} 1`);
	const removed = follow(member);
	await through(removed, "ready");
	await request(owner, `/api/project/members/${memberId}`, "DELETE", undefined, 204);
	const privateMessage = await send(owner, "private");
	assert((await removed.next()).done);
	await decide(member, blocked.call, "allow_once", 404);
	await decide((await login(keys.MEMBER_KEY)).token, blocked.call, "allow_once", 404);
	await decide(owner, blocked.call, "allow_once", 403);
	await interrupt(owner, blocked.id);
	await request(member, `${chat}/events`, "GET", undefined, 404);
	await request(member, `${child}/search?q=invoices`, "GET", undefined, 404);
	await waitTurn(owner, privateMessage, "done");
	stop();
	start();
	await logContains("Listening on");
	const revoked = await waitTurn(owner, delayed, "cancelled", child);
	assert.equal(revoked.state.endRequested, "lost_reach");
	await request(owner, `/api/chats/${approved.call.target}`, "GET", undefined, 404);
	console.log("Project revocation blocked a previously approved brief before admission on restart");
	const saved = await waitTurn(owner, await send(owner, "brief snapshot"), "waiting");
	stop(false);
	cpSync(disk, backup, { recursive: true });
	const files = readdirSync(backup, { recursive: true }).filter((file) =>
		statSync(resolve(backup, file)).isFile(),
	);
	const size = files.reduce((sum, file) => sum + statSync(resolve(backup, file)).size, 0);
	start(backup);
	await eventually(
		() =>
			fetch(`${url}/health`)
				.then((r) => r.ok)
				.catch(() => false),
		"cold restore",
	);
	await request(member, chat, "GET", undefined, 404);
	await request(other, chat, "GET", undefined, 401);
	const restored = await view(owner);
	assert.equal(
		restored.turns.find((turn) => turn.message.id === privateMessage.id).reply.content,
		"Received private",
	);
	assert.deepEqual(restored.turns[0], saved);
	await decide(owner, saved.call, "deny");
	await waitTurn(owner, saved.message, "done");
	assert((await view(owner, child)).turns.some((turn) => turn.id === recipient.turns[0].id));
	await waitTurn(owner, await send(owner, "restored"), "done");
	console.log(
		`Session and project revocation closed streams and survived cold restore. Copied ${files.length} files, ${size} bytes, decided a pending approval and completed a new turn`,
	);
}

try {
	image = docker("build", "--quiet", "--label", `proof=${randomUUID()}`, ".");
	console.log("Image bytes", docker("image", "inspect", "--format", "{{.Size}}", image));
	await exerciseWorkspace();
	await exerciseSplitChats();
} catch (error) {
	if (container) console.error(docker("logs", container));
	throw error;
} finally {
	if (container) docker("rm", "--force", container);
	if (image) docker("image", "rm", image);
	rmSync(directory, { recursive: true, force: true });
}
