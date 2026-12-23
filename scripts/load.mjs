// Exercise the same HTTP, Better Auth, model and SSE paths on workerd and on
// a private staging installation. Only standalone exposes SQLite/RPC counters.
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { replyChunks } from "./staging/reply.mjs";
import { staging } from "./staging/target.mjs";
import { follow } from "./test/events.mjs";
import { client, createBot } from "./test/installation.mjs";
import { live } from "./test/load-stream.mjs";
import { modelProvider } from "./test/model.mjs";
import { eventually, standalone } from "./test/standalone.mjs";

const { values } = parseArgs({
	options: {
		members: { type: "string", default: "4" },
		workspaces: { type: "string", default: "1" },
		chats: { type: "string" },
		rounds: { type: "string", default: "3" },
		"sign-ins": { type: "string", default: "0" },
		"batch-sessions": { type: "boolean", default: false },
		"busy-first": { type: "boolean", default: false },
		staging: { type: "string" },
		raw: { type: "boolean", default: false },
		disconnect: { type: "boolean", default: false },
	},
});
function count(option, value, min, max) {
	const n = Number(value);
	assert.ok(Number.isInteger(n) && n >= min && n <= max, `--${option} must be ${min}..${max}`);
	return n;
}
// The server allows ten signups per hour from one IP. Respect the separate
// Better Auth sign-in limit when signing back into existing test accounts.
const signInBurst = 3;
const signInWindowMs = 10_500;
const members = count("members", values.members, 1, 10);
const workspaces = count("workspaces", values.workspaces, 1, members);
const chats = count("chats", values.chats ?? members, members, 128);
const rounds = count("rounds", values.rounds, 1, 20);
const signIns = count("sign-ins", values["sign-ins"], 0, Math.min(signInBurst, members));
const batchSessions = values["batch-sessions"];
assert.ok(!values.staging || !batchSessions, "--batch-sessions is a local experiment only");
const busyFirst = values["busy-first"];
assert.ok(
	!busyFirst || (workspaces > 1 && chats > members),
	"--busy-first needs multiple workspaces and more chats than members",
);
const { raw, disconnect } = values;
assert.ok(!raw || !disconnect, "--disconnect requires the SDK");
const settings = {
	members,
	workspaces,
	chats,
	rounds,
	signIns,
	batchSessions,
	busyFirst,
	raw,
	disconnect,
};
const remote = values.staging ? await staging(values.staging) : undefined;
const server = remote ?? (await standalone({ meter: true, batchSessions }));
const { origin } = server;
const model = remote?.model ?? (await modelProvider({ streamReply: replyChunks }));
const id = crypto.randomUUID().slice(0, 8);
let closing = false;
const streams = [];
const users = [];
const groups = [];
const samples = { send: [], firstText: [], reply: [], read: [], signIn: [] };
const results = [];
const now = () => performance.now();

async function prepare() {
	if (remote) await remote.checkGate();
	else await server.start();
	// Respect the production sign-in limit during setup. The timed burst uses
	// separate sessions without closing the chats' own credentials.
	for (let i = 0; i < members; i++) {
		const label = `Load${i + 1}`;
		if (remote) {
			if (i && i % signInBurst === 0) await delay(signInWindowMs);
			users.push(await remote.account(label));
		} else {
			const user = client(origin);
			const { user: member } = await user.register(label);
			users.push({
				user,
				member,
				login: { email: member.email, password: "disposable-test-member" },
			});
		}
	}
	for (const [i, { user, member }] of users.entries()) {
		const index = i % workspaces;
		if (i < workspaces) {
			const slug = `load-${id}-${index}`;
			const workspace = await user.json("/workspaces", { name: `Load ${id} ${index}`, slug }, 201);
			const space = `/workspaces/${slug}`;
			const bot = await createBot(user, space, model);
			const { id: projectId } = await user.json(
				`${space}/projects`,
				{ name: "Trail walks", leadBotId: bot.id, visibility: "private" },
				201,
			);
			groups.push({ owner: user, space, project: `/projects/${projectId}`, id: workspace.id });
		} else {
			const { owner, space, project } = groups[index];
			const invite = await owner.json(
				`${space}/invitations`,
				{ email: member.email, role: "member" },
				201,
			);
			await user.json(`/invitations/${invite.id}/accept`, {});
			await owner.json(`${project}/members`, { memberId: member.id }, 204);
		}
	}
	// Start each chat and let the model finish one warm-up reply.
	const entries = await Promise.all(
		Array.from({ length: chats }, async (_, i) => {
			// Everyone opens one chat. Concentrate the remaining work in the
			// first workspace to see whether other customers slow down too.
			const member = busyFirst && i >= members ? 0 : i % members;
			const { user } = users[member];
			const group = member % workspaces;
			const { chat } = await user.json(
				`${groups[group].project}/chats`,
				{ message: "Plan a walk", retryKey: crypto.randomUUID() },
				201,
			);
			const path = `/chats/${chat.id}`;
			await eventually(
				() => user.json(path),
				(v) => v.messages.length === 2 && v.messages.at(-1).status === "complete",
				"warm-up chat",
				60_000,
			);
			return { user, path, group };
		}),
	);
	if (workspaces > 1) {
		for (const [i, { owner }] of groups.entries())
			await owner.json(entries[(i + 1) % workspaces].path, undefined, 404);
	}
	if (remote && signIns) await delay(signInWindowMs);
	async function open(user, path, drop = false) {
		const stream = raw
			? await follow(user, path, undefined, 30 * 60_000, true)
			: live(user, origin, path, drop);
		streams.push(stream);
		stream.ended.then(
			() => {
				stream.finished = true;
				if (!closing)
					console.warn(
						"Early stream close",
						path,
						stream.events.length,
						stream.events.at(-1)?.event.type,
					);
			},
			() => {
				stream.finished = true;
			},
		);
		await eventually(
			() => stream.events,
			(events) => events.some((e) => e.event.type === "ready"),
			`open ${path}`,
		);
		return stream;
	}
	await Promise.all(
		users.flatMap(({ user }, i) => [open(user, "/me"), open(user, groups[i % workspaces].space)]),
	);
	await Promise.all(
		entries.map(async (entry, i) => {
			entry.stream = await open(entry.user, entry.path, disconnect && i === 0);
		}),
	);
	console.log(
		`${streams.length} live streams ready in ${workspaces} workspace${workspaces === 1 ? "" : "s"}`,
	);
	return entries;
}

async function measureTurn({ user, path, group, stream }, round) {
	const mark = stream.events.length;
	const cursor = stream.events.findLast((frame) => frame.id)?.id;
	const start = now();
	await user.json(
		`${path}/messages`,
		{
			message: `Packing list ${round}. ${"Map, water, headlamp, snacks, raincoat. ".repeat(4)}`,
			retryKey: crypto.randomUUID(),
		},
		201,
	);
	samples.send.push(now() - start);
	const frames = () => stream.events.slice(mark);
	let done;
	try {
		done = await eventually(
			() => {
				if (stream.finished) throw new Error(`Stream closed on ${path}`);
				const frame = frames().find(
					(e) => e.event.type === "message.completed" || e.event.type === "message.failed",
				);
				if (frame?.event.type === "message.failed") throw new Error(`Model failed on ${path}`);
				return frame;
			},
			Boolean,
			`completion ${path}`,
			30_000,
		);
	} catch (error) {
		const view = await user.json(path);
		console.error("Missing completion", path, {
			round,
			closed: Boolean(stream.finished),
			events: frames().map((e) => e.event.type),
			saved: view.messages.map((m) => [m.status, m.content?.length]),
		});
		if (cursor) {
			const replay = await replayCompletion(user, path, cursor).catch(() => undefined);
			console.error("Completion recovered by replay", Boolean(replay));
		}
		throw error;
	}
	const first = frames().find(
		(e) =>
			e.event.type === "message.delta" &&
			e.event.text &&
			e.event.messageId === done.event.messageId,
	);
	assert.ok(first, "no text before completion");
	assert.equal(done.event.content.trim(), replyChunks().join("").trim());
	samples.firstText.push(first.seen - start);
	samples.reply.push(done.seen - start);
	results.push({ group, firstText: first.seen - start });
}

async function replayCompletion(user, path, cursor) {
	const replay = await follow(user, path, cursor, 20_000);
	try {
		return await eventually(
			() => replay.events.find((frame) => frame.event.type === "message.completed"),
			Boolean,
			"replaying a completion",
		);
	} finally {
		await replay.close();
	}
}

async function runRound(entries, round) {
	let running = true;
	const turns = Promise.allSettled(entries.map((entry) => measureTurn(entry, round))).finally(
		() => {
			running = false;
		},
	);
	const reads = async () => {
		for (let i = 0; running; i++) {
			await delay(100);
			const { user, path } = entries[i % entries.length];
			const start = now();
			await user.json(path);
			samples.read.push(now() - start);
		}
	};
	const logins =
		round === 1
			? users.slice(0, signIns).map(async ({ login }) => {
					const other = client(origin, { authorization: remote?.authorization });
					const start = now();
					await other.json("/auth/sign-in/email", login);
					samples.signIn.push(now() - start);
					await other.json("/auth/sign-out", {});
					await other.json("/me", undefined, 401);
				})
			: [];
	// Finish the other turns before teardown so one failed stream does not
	// cause a second wave of disconnects in otherwise healthy chats.
	const others = await Promise.allSettled([reads(), ...logins]);
	const failed = [...(await turns), ...others].filter((result) => result.status === "rejected");
	if (failed.length)
		throw new AggregateError(
			failed.map((f) => f.reason),
			"Round failed",
		);
	if (!remote) assert.equal(model.requests.length, chats * (round + 1));
	console.log("Completed round", round, "of", rounds);
}

function summary(times) {
	const ordered = times.toSorted((a, b) => a - b);
	const p = (f) => Math.round(ordered[Math.ceil(ordered.length * f) - 1]);
	return { count: times.length, p50: p(0.5), p95: p(0.95), p99: p(0.99), max: p(1) };
}

async function meter() {
	if (remote) return;
	const query = new URLSearchParams(groups.map(({ id }) => ["workspace", id]));
	const response = await fetch(`${origin}/api/__meter?${query}`);
	assert.equal(response.status, 200);
	const { directory, workspaces } = await response.json();
	return { directory, ...workspaces };
}

function usage(before, after) {
	if (!before) return;
	const counts = { statements: 0, rowsRead: 0, rowsWritten: 0, databaseSize: 0 };
	for (const [key, record] of Object.entries(before)) {
		assert.equal(record.instance, after[key].instance, "meter reset");
		for (const field of Object.keys(counts)) counts[field] += after[key][field] - record[field];
	}
	const calls = Object.fromEntries(
		Object.entries(before.directory.calls).map(([key, n]) => [key, after.directory.calls[key] - n]),
	);
	return { calls, ...counts };
}

try {
	console.log({ target: remote?.origin ?? "standalone", ...settings });
	const entries = await prepare();
	const before = await meter();
	const startedAt = new Date().toISOString();
	const start = now();
	for (let round = 1; round <= rounds; round++) await runRound(entries, round);
	const elapsedMs = Math.round(now() - start);
	const measured = usage(before, await meter());
	const first = entries[0];
	if (disconnect) assert.ok(first.stream.resumes.length, "SDK did not send Last-Event-ID");
	if (raw) {
		const ready = first.stream.events.find((frame) => frame.event.type === "ready");
		assert.ok(ready.id);
		const replayed = await replayCompletion(first.user, first.path, ready.id);
		assert.equal(
			replayed.id,
			first.stream.events.find((frame) => frame.event.type === "message.completed").id,
		);
	}
	for (const { user, path, stream } of entries) {
		const completed = stream.events.filter((e) => e.event.type === "message.completed");
		assert.equal(completed.length, rounds);
		assert.equal(new Set(completed.map((e) => e.event.messageId)).size, rounds);
		const history = await user.json(path);
		assert.equal(history.messages.length, 2 * (rounds + 1));
		assert.equal(history.messages.at(-1).status, "complete");
	}
	for (const { events, finished } of streams) {
		assert.ok(!events.some((e) => e.event.type === "reset"));
		assert.ok(!finished, "stream closed before verification");
	}
	if (batchSessions) {
		// Include the local experiment in the same sign-out check as the
		// standalone installation. Observe the wire without SDK retries.
		const watching = await follow(first.user, first.path);
		try {
			await first.user.json("/auth/sign-out", {});
			await watching.ended;
			await first.user.json(first.path, undefined, 401);
		} finally {
			await watching.close();
		}
	}
	const latencyMs = Object.fromEntries(
		Object.entries(samples)
			.filter(([, times]) => times.length)
			.map(([name, times]) => [name, summary(times)]),
	);
	const workspaceFirstTextMs = groups.map((_, index) =>
		summary(results.filter((item) => item.group === index).map((item) => item.firstText)),
	);
	console.log(
		JSON.stringify({
			target: remote ? "staging" : "standalone",
			...settings,
			startedAt,
			streams: streams.length,
			reconnects: raw ? undefined : streams.reduce((sum, s) => sum + s.reconnects, 0),
			resumes: raw ? undefined : streams.reduce((sum, s) => sum + s.resumes.length, 0),
			turns: rounds * chats,
			elapsedMs,
			latencyMs,
			workspaceFirstTextMs,
			measured,
		}),
	);
} catch (error) {
	console.error("Stopped after", samples.reply.length, "measured replies", server.log?.() ?? "");
	throw error;
} finally {
	closing = true;
	await Promise.allSettled(streams.map((stream) => stream.close()));
	if (remote) await Promise.allSettled(users.map(({ user }) => user.json("/auth/sign-out", {})));
	else {
		await server.close();
		model.close();
	}
}
