// Measure a simple exchange on unmodified production Worker modules. These
// are local SQLite cursor counters, not an invoice or a load test.
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { follow } from "./test/events.mjs";
import { createBot, createProject } from "./test/installation.mjs";
import { modelProvider } from "./test/model.mjs";
import { eventually, standalone } from "./test/standalone.mjs";

const words =
	"trail boots water ridge summit map compass layers rain jacket snack lunch camp tent stove fuel valley river bridge forest pine granite switchback blister socks sunscreen hat headlamp whistle permit parking trailhead lake meadow".split(
		" ",
	);
function prose(seed, length) {
	let message = "";
	for (let i = 0; message.length < length; i++)
		message += `${words[(seed * 7 + i * 13) % words.length]}${i % 11 === 10 ? ". " : " "}`;
	return message.trim();
}

const usage = "Usage: bun run measure:workerd [--parallel 1..32 [--workspaces 1..parallel]]";
function parseOptions(args) {
	const options = { parallel: undefined, workspaces: 1 };
	for (let i = 0; i < args.length; i += 2) {
		const name = args[i]?.startsWith("--") ? args[i].slice(2) : "";
		const value = Number(args[i + 1]);
		if (!(name in options) || !Number.isInteger(value)) throw new Error(usage);
		options[name] = value;
	}
	const { parallel, workspaces } = options;
	if (parallel !== undefined && (parallel < 1 || parallel > 32)) throw new Error(usage);
	if (workspaces < 1 || workspaces > (parallel ?? 1)) throw new Error(usage);
	return options;
}
const options = parseOptions(process.argv.slice(2));

const server = await standalone({ meter: true });
const model = await modelProvider({
	streamReply: (id) =>
		prose(id, 800)
			.slice(0, 800)
			.match(/.{1,80}/g),
});

const fields = ["statements", "rowsRead", "rowsWritten", "databaseSize"];
const meteredWorkspaces = [];

/** Counters of the directory, the sum over every workspace this run made
 * (each its own SQLite Durable Object), and the total of both.
 */
async function counters() {
	const query = meteredWorkspaces.map((id) => `workspace=${id}`).join("&");
	const response = await fetch(`${server.origin}/api/__meter?${query}`, {
		signal: AbortSignal.timeout(5000),
	});
	assert.equal(response.status, 200);
	const { directory, workspaces } = await response.json();
	assert.equal(Object.keys(workspaces).length, meteredWorkspaces.length);
	const workspace = Object.fromEntries(
		[...fields, "disconnected"].map((key) => [
			key,
			Object.values(workspaces).reduce((sum, object) => sum + object[key], 0),
		]),
	);
	const total = Object.fromEntries(fields.map((key) => [key, directory[key] + workspace[key]]));
	return { ...total, directory, workspace };
}

function difference(after, before) {
	const subtract = (a, b) => Object.fromEntries(fields.map((key) => [key, a[key] - b[key]]));
	return {
		...subtract(after, before),
		directory: subtract(after.directory, before.directory),
		workspace: subtract(after.workspace, before.workspace),
	};
}

function show(label, delta) {
	const pick = (object) => Object.fromEntries(fields.map((key) => [key, object[key]]));
	console.log(label, pick(delta), "directory", delta.directory, "workspace", delta.workspace);
}

// Let the last workflow commit and deliver its events. Avoid repeatedly
// reading the chat while measuring a turn.
async function settled() {
	let last = await counters();
	let since = Date.now();
	const deadline = Date.now() + 10_000;
	while (Date.now() - since < 1000) {
		assert.ok(Date.now() < deadline, "database stayed busy");
		await delay(100);
		const next = await counters();
		if (next.statements !== last.statements) since = Date.now();
		last = next;
	}
	return last;
}

const median = (values) => {
	const sorted = values.toSorted((a, b) => a - b);
	const middle = sorted.length / 2;
	return (sorted[middle - 1] + sorted[middle]) / 2;
};

const workspaceId = async (json, slug) =>
	(await json("/workspaces")).find((workspace) => workspace.slug === slug).id;

/** Repeats the workspace, model, bot and project steps of createProject, so
 * every workspace serves its chats from the same setup.
 */
async function addProject({ json }, index) {
	const slug = `ember-${index}`;
	const { id } = await json("/workspaces", { name: `Ember ${index}`, slug }, 201);
	const space = `/workspaces/${slug}`;
	const bot = await createBot({ json }, space, model);
	const project = await json(
		`${space}/projects`,
		{ name: "Trail walks", visibility: "private", leadBotId: bot.id },
		201,
	);
	return { id, projectPath: `/projects/${project.id}` };
}

async function measureTurns({ owner, json, projectPath, space }) {
	const { chat } = await json(
		`${projectPath}/chats`,
		{ retryKey: crypto.randomUUID(), message: prose(1000, 120) },
		201,
	);
	const path = `/chats/${chat.id}`;
	await eventually(
		() => json(path),
		(view) => view.messages.at(-1)?.status === "complete",
		"opening reply",
	);
	const stream = await follow(owner, path, undefined, 180_000);
	await eventually(
		() => stream.events,
		(events) => events.some((frame) => frame.event.type === "ready"),
		"subscription",
	);
	const completed = () =>
		stream.events.filter((frame) => frame.event.type === "message.completed").length;
	const phases = [];
	let before = await settled();
	const start = before;
	const record = async (label) => {
		const after = await settled();
		const delta = difference(after, before);
		before = after;
		show(label, delta);
		return delta;
	};
	try {
		for (let turn = 1; turn <= 20; turn++) {
			const target = completed() + 1;
			await json(
				`${path}/messages`,
				{ retryKey: crypto.randomUUID(), message: prose(turn, 160) },
				201,
			);
			await eventually(completed, (n) => n >= target, "live completion");
			phases.push(await record(`Turn ${turn}`));
		}
		assert.equal(model.requests.length, phases.length + 1);
		assert.equal(completed(), phases.length);
		const medians = (pick) =>
			Object.fromEntries(
				["statements", "rowsRead", "rowsWritten"].map((key) => [
					key,
					median(phases.map((phase) => pick(phase)[key])),
				]),
			);
		console.log(
			"Median per turn",
			medians((phase) => phase),
			"directory",
			medians((phase) => phase.directory),
			"workspace",
			medians((phase) => phase.workspace),
		);
		const growth = difference(before, start);
		console.log("Average change in database bytes per turn", {
			total: growth.databaseSize / phases.length,
			directory: growth.directory.databaseSize / phases.length,
			workspace: growth.workspace.databaseSize / phases.length,
		});
		await json(path);
		await record("Read chat");
		await json(`${space}/search`, { query: "summit" });
		await record("Search workspace");
	} finally {
		await stream.close();
	}
}

function summarize(samples) {
	const sorted = samples.toSorted((a, b) => a - b);
	const percentile = (fraction) => Math.round(sorted[Math.ceil(fraction * sorted.length) - 1]);
	return { count: samples.length, p50: percentile(0.5), p95: percentile(0.95), max: percentile(1) };
}

// Each chat has its own stream and five paced replies. Also read a rotating
// chat during the batch to see how its object serves other requests. Chat i
// lives in project i % projects.length, so one workspace holds every chat or
// each workspace holds an equal share.
async function measureParallel({ json, owner }, projects, count) {
	const send = (path, i) =>
		json(path, { message: prose(i, 160), retryKey: crypto.randomUUID() }, 201);
	const paths = await Promise.all(
		Array.from({ length: count }, async (_, i) => {
			const { chat } = await send(`${projects[i % projects.length]}/chats`, i);
			return `/chats/${chat.id}`;
		}),
	);
	await Promise.all(
		paths.map((path) =>
			eventually(
				() => json(path),
				(view) => view.messages.at(-1)?.status === "complete",
				"opening reply",
				30_000,
			),
		),
	);
	assert.equal(model.requests.length, count);
	const streams = [];
	const samples = { send: [], read: [], reply: [] };
	const rounds = 5;
	const start = await settled();
	try {
		for (const path of paths) streams.push(await follow(owner, path, undefined, 240_000));
		await eventually(
			() => streams,
			(list) => list.every((stream) => stream.events.some(({ event }) => event.type === "ready")),
			"subscriptions",
		);
		const completed = (i) =>
			streams[i].events.filter(({ event }) => event.type === "message.completed").length;
		for (let round = 0; round < rounds; round++) {
			let running = true;
			const turns = Promise.all(
				paths.map(async (path, i) => {
					const prior = completed(i);
					const started = performance.now();
					await send(`${path}/messages`, (round + 1) * count + i);
					samples.send.push(performance.now() - started);
					await eventually(
						() => completed(i),
						(n) => n > prior,
						"live completion",
						30_000,
					);
					samples.reply.push(performance.now() - started);
				}),
			).finally(() => {
				running = false;
			});
			const reads = async () => {
				for (let i = 0; running; i++) {
					await delay(100);
					const started = performance.now();
					await json(paths[i % count]);
					samples.read.push(performance.now() - started);
				}
			};
			await Promise.all([turns, reads()]);
			assert.equal(model.requests.length, count * (round + 2));
		}
		for (const [i, path] of paths.entries()) {
			const { messages } = await json(path);
			assert.equal(messages.length, (rounds + 1) * 2);
			assert.equal(messages.at(-1).status, "complete");
			assert.equal(completed(i), rounds);
		}
		const label = `${count} chats in ${projects.length} workspace${projects.length === 1 ? "" : "s"}`;
		for (const [kind, times] of Object.entries(samples))
			console.log(`${label}, ${kind} (ms)`, summarize(times));
		show(`${label}, ${count * rounds} replies and their reads`, difference(await settled(), start));
	} finally {
		await Promise.all(streams.map((stream) => stream.close()));
	}
	// Standalone workerd may first observe a disconnect at the next ping.
	await eventually(
		counters,
		(state) => state.workspace.disconnected >= count,
		"disconnected streams",
		30_000,
	);
	const { directory, workspace } = await counters();
	assert.equal(workspace.disconnected, count);
	assert.equal(directory.disconnected, 0);
	assert.equal(model.requests.length, count * (rounds + 1));
	console.log("All stream disconnects reached the workspace Durable Objects");
}

try {
	await server.start();
	const installation = await createProject(server.origin, model);
	meteredWorkspaces.push(await workspaceId(installation.json, "ember"));
	if (options.parallel === undefined) await measureTurns(installation);
	else {
		const projects = [installation.projectPath];
		for (let index = 2; index <= options.workspaces; index++) {
			const { id, projectPath } = await addProject(installation, index);
			meteredWorkspaces.push(id);
			projects.push(projectPath);
		}
		await measureParallel(installation, projects, options.parallel);
	}
} finally {
	await server.close();
	model.close();
}
