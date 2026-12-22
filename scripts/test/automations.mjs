import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { eventually } from "./standalone.mjs";

export async function checkAutomations(server, { json, projectPath, space }, model) {
	const automations = `${projectPath}/automations`;
	const create = (name, trigger) =>
		json(
			automations,
			{
				name,
				instructions: "Share the latest trail conditions.",
				state: "enabled",
				triggers: [trigger],
			},
			201,
		);
	const completed = async (id) => {
		const row = await eventually(
			async () => (await json(automations)).find((item) => item.id === id),
			(item) => ["completed", "failed"].includes(item?.status?.latestRun?.state),
			"completed run",
		);
		const run = row.status.latestRun;
		assert.equal(run.state, "completed", run.error ?? "run failed");
		return run;
	};
	const {
		automation,
		secrets: [{ triggerId, secret }],
	} = await create("On a trail report", {
		kind: "webhook",
		auth: { kind: "hmac", algorithm: "sha256", encoding: "hex", header: "X-Report-Signature" },
	});
	const body = '\uFEFF{ "trail":  "open" }';
	const signature = createHmac("sha256", secret).update(body).digest("hex");
	const key = crypto.randomUUID();
	const post = (payload) =>
		fetch(`${server.origin}/api/webhooks/triggers/${triggerId}`, {
			method: "POST",
			body: payload,
			headers: {
				"content-type": "application/json",
				"Idempotency-Key": key,
				"X-Report-Signature": signature,
			},
			signal: AbortSignal.timeout(8000),
		});
	const wrong = await post(body.trim());
	assert.equal(wrong.status, 401);
	await wrong.body?.cancel();
	const before = model.requests.length;
	const results = await Promise.all(
		Array.from({ length: 4 }, async () => {
			const response = await post(body);
			const value = await response.json();
			assert.equal(response.status, 202, JSON.stringify(value));
			return value;
		}),
	);
	assert.equal(results.filter((r) => !r.duplicate).length, 1);
	const run = await completed(automation.id);
	assert.ok(results.every((r) => r.runId === run.id));
	assert.equal(model.requests.length, before + 1);
	const list = await json(`${projectPath}/chats`);
	const feed = list.automations.find((entry) => entry.automation.id === automation.id);
	const details = await json(`/chats/${feed.chat.id}`);
	assert.equal(details.automation.id, automation.id);
	assert.equal(details.automation.failed, false);
	console.log("Exact signed webhook bytes and one run for four concurrent deliveries");

	for (const kind of ["basic", "bearer"]) {
		const {
			automation,
			secrets: [{ triggerId, secret }],
		} = await create(`Report by ${kind}`, {
			kind: "webhook",
			auth: kind === "basic" ? { kind, username: "sender" } : { kind },
		});
		const address = `${server.origin}/api/hooks/triggers/${triggerId}`;
		const deliver = async (key) =>
			fetch(address, {
				method: "POST",
				body: "{}",
				headers: {
					"content-type": "application/json",
					authorization:
						kind === "basic"
							? `Basic ${Buffer.from(`sender:${key}`).toString("base64")}`
							: `Bearer ${key}`,
				},
			});
		const wrong = await deliver("not-a-secret");
		assert.equal(wrong.status, 401);
		await wrong.body?.cancel();
		const accepted = await deliver(secret);
		assert.equal(accepted.status, 202, await accepted.text());
		await completed(automation.id);
	}
	console.log("Basic and Bearer webhook credentials reach their workspace");

	// A routine due at the next whole minute, at least five seconds ahead.
	// With workerd restarted, no requests may arrive until the alarm wakes it.
	const next = new Date(Math.ceil((Date.now() + 5_000) / 60_000) * 60_000);
	const { automation: routine } = await create("Morning briefing", {
		kind: "routine",
		schedule: { repeat: "cron", expression: `${next.getUTCMinutes()} ${next.getUTCHours()} * * *` },
		timezone: "UTC",
	});
	const due = Date.parse(routine.triggers[0].nextScheduledAt);
	assert.equal(due, next.getTime());
	const calls = model.requests.length;
	await server.stop("SIGKILL");
	await server.start();
	await eventually(
		() => model.requests.length,
		(n) => n > calls,
		"routine after restart without traffic",
		due - Date.now() + 20_000,
	);
	assert.ok(Date.now() >= due);
	await completed(routine.id);
	assert.equal(model.requests.length, calls + 1);
	const month = new Date().toISOString().slice(0, 7);
	const usage = await json(`${space}/usage?month=${month}`);
	assert.ok(usage.unknownCostRequests > 0);
	assert.ok(
		usage.models.some((entry) => entry.model === "hiking-v1" && entry.unknownCostRequests > 0),
	);
	console.log(
		"Routine due after SIGKILL ran once without traffic and usage with unknown cost was counted",
	);
}
