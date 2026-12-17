import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import type { StreamEvent } from "@sugabots/contracts";
import { query } from "@sugabots/core/database/database";
import {
	chat,
	event,
	lane,
	modelRequest,
	session,
	toolCall,
	turn,
} from "@sugabots/core/database/schema";
import { closeDatabase, holdTransaction, onDatabase } from "@sugabots/core/database/testing";
import { and, asc, eq, inArray, type SQL, sql } from "drizzle-orm";
import { afterAll, beforeEach, expect, it, onTestFinished } from "vitest";
import { createEventsApi } from "../../packages/sdk/src/events.ts";
import { type Fixture, fixture, type SignedInMember } from "./fixtures.ts";
import { FINAL_TEXT, SLOW_MARKER, START_CHAT_CALLS } from "./provider.ts";

const container = process.env.WORKERD_TEST_CONTAINER;
const postgres = process.env.WORKERD_TEST_POSTGRES;
if (!container || !postgres || !process.env.DATABASE_URL?.includes("@127.0.0.1:")) {
	throw new Error("Run through docker/workerd/verify.sh with a disposable database");
}

const docker = (...args: string[]) => execFileSync("docker", args, { encoding: "utf8" }).trim();
const address = () => `http://${docker("port", container, "3000/tcp")}`;
const eventually = { interval: 100, timeout: 12_000 };
let origin = address();

async function ready() {
	await expect
		.poll(async () => {
			const response = await fetch(`${origin}/api/health`, {
				signal: AbortSignal.timeout(3000),
			}).catch(() => undefined);
			return response?.status;
		}, eventually)
		.toBe(200);
}

beforeEach(ready, 20_000);
afterAll(closeDatabase);

const execute = (statement: SQL) => onDatabase((db) => db.execute(statement, "objects"));
const pending = () =>
	execute(sql`select execution_id, deferred_name, attempts from workerd_signal`);

const turns = (f: Fixture) =>
	onDatabase((db) => db.select().from(turn).where(eq(turn.chatId, f.chatId)));
const calls = (f: Fixture) =>
	onDatabase((db) =>
		db
			.select()
			.from(toolCall)
			.where(eq(toolCall.chatId, f.chatId))
			.orderBy(asc(toolCall.sdkToolCallId)),
	);
const ledger = (f: Fixture) =>
	onDatabase((db) =>
		db
			.select()
			.from(modelRequest)
			.where(eq(modelRequest.workspaceId, f.workspaceId))
			.orderBy(asc(modelRequest.startedAt)),
	);
const chats = (f: Fixture) =>
	onDatabase((db) =>
		db
			.select({ title: chat.title })
			.from(chat)
			.where(eq(chat.workspaceId, f.workspaceId))
			.orderBy(asc(chat.title)),
	);

const inspectJournal = readFileSync(new URL("./journal.mjs", import.meta.url), "utf8");
const journal = async (f: Fixture): Promise<unknown> => {
	const [current] = await turns(f);
	if (!current?.executionId) throw new Error("No execution for this turn");
	return executionJournal(current.executionId);
};
const executionJournal = (executionId: string): unknown => {
	const persisted = docker(
		"exec",
		container,
		"node",
		"--input-type=module",
		"-e",
		inspectJournal,
		executionId,
	);
	return persisted ? JSON.parse(persisted) : undefined;
};

const authorization = (member: SignedInMember) => `Bearer ${member.token}`;
async function request(
	member: SignedInMember,
	path: string,
	expected: number,
	body?: object,
	method = body ? "POST" : "GET",
) {
	const response = await fetch(`${origin}/api${path}`, {
		method,
		headers: {
			authorization: authorization(member),
			...(body ? { "content-type": "application/json" } : {}),
		},
		body: body ? JSON.stringify(body) : undefined,
		signal: AbortSignal.timeout(6000),
	});
	expect(response.status, `${path} ${await response.text()}`).toBe(expected);
}

const send = (f: Fixture, message = "Start two chats.", member = f.asker) =>
	request(member, `/chats/${f.chatId}/messages`, 201, { retryKey: crypto.randomUUID(), message });
const interrupt = (f: Fixture, id: string, member = f.asker) =>
	request(member, `/chats/${f.chatId}/turns/${id}/interrupt`, 202, {});
const decide = (
	member: SignedInMember,
	call: typeof toolCall.$inferSelect,
	decision: "allow_once" | "deny",
	status = 202,
) =>
	request(member, `/tool-calls/${call.id}/approval`, status, {
		approvalId: call.approvalId,
		decision,
	});

// Use the SDK's real reconnection and Last-Event-ID handling. Docker may
// allocate a new loopback port when it restarts the same container.
async function follow(f: Fixture, member: SignedInMember, reconnect?: Promise<void>) {
	const received: StreamEvent[] = [];
	const resumed: string[] = [];
	const responses: number[] = [];
	const events = createEventsApi({
		baseUrl: `${origin}/api`,
		retryMs: 100,
		fetch: async (input, init) => {
			const headers = new Headers(init?.headers);
			headers.set("authorization", authorization(member));
			const url = new URL(input instanceof Request ? input.url : String(input));
			const cursor = headers.get("last-event-id");
			if (cursor) await reconnect;
			const response = await fetch(origin + url.pathname, { ...init, headers });
			responses.push(response.status);
			if (response.ok && cursor) resumed.push(cursor);
			return response;
		},
	}).chat(f.chatId);
	onTestFinished(() => events.close());
	const ended = (async () => {
		for await (const item of events) received.push(item);
	})().catch((error: unknown) => error);
	const waitFor = async (type: string, count = 1) => {
		await expect
			.poll(() => received.filter((item) => item.type === type).length, eventually)
			.toBeGreaterThanOrEqual(count);
	};
	await waitFor("ready");
	return { received, resumed, responses, ended, waitFor, close: events.close };
}

async function park(f: Fixture) {
	await send(f);
	await expect.poll(() => turns(f), eventually).toMatchObject([{ status: "waiting" }]);
	await expect
		.poll(
			() =>
				onDatabase((db) =>
					db.select({ state: lane.state }).from(lane).where(eq(lane.subject, f.chatId)),
				),
			eventually,
		)
		.toEqual([{ state: "idle" }]);
	await expect
		.poll(() => journal(f), eventually)
		.toMatchObject({ result: "Suspended", pending: false });
	const [allowed, denied] = await calls(f);
	if (!allowed || !denied) throw new Error("The bot did not request both approvals");
	expect([allowed, denied]).toMatchObject(
		[START_CHAT_CALLS.allowed, START_CHAT_CALLS.denied].map((call) => ({
			sdkToolCallId: call.id,
			status: "awaiting_approval",
			approvalStatus: "pending",
			approvalId: expect.any(String),
		})),
	);
	return { allowed, denied };
}

it("recovers a committed decision without traffic, deduplicates a lost acknowledgment and rolls a decision back", async () => {
	const f = await fixture();
	const path = `/chats/${f.chatId}/events`;
	await request(f.outsider, path, 404);
	const reconnect = Promise.withResolvers<void>();
	onTestFinished(() => reconnect.resolve());
	const followers = await Promise.all([
		follow(f, f.asker, reconnect.promise),
		follow(f, f.listener, reconnect.promise),
	]);
	const { allowed, denied } = await park(f);
	for (const follower of followers) await follower.waitFor("tool_call.started", 2);
	await decide(f.outsider, allowed, "allow_once", 404);

	// Both clients must miss the decision and replay it when they reconnect.
	docker("kill", "--signal=KILL", container);
	docker("start", container);
	origin = address();
	await ready();

	// Hold the signal until the HTTP transaction has committed and the process has died.
	await execute(
		sql`alter table workerd_signal alter column next_attempt_at set default 'infinity'`,
	);
	await decide(f.asker, denied, "deny");
	await decide(f.asker, denied, "allow_once", 409);
	expect(await pending()).toMatchObject([
		{ deferred_name: `approval/${denied.approvalId}`, attempts: 0 },
	]);
	docker("kill", "--signal=KILL", container);
	await execute(sql`alter table workerd_signal alter column next_attempt_at set default now()`);

	// Reject the acknowledgment after SQLite accepted the decision. A
	// sequence survives the failed DELETE and tells us when to crash again.
	await execute(sql`create sequence acknowledgments`);
	await execute(sql`create function lose_ack() returns trigger language plpgsql as $$
		begin
			perform nextval('acknowledgments');
			raise exception 'simulated loss of acknowledgment';
		end $$`);
	await execute(sql`create trigger lose_ack before delete on workerd_signal
		for each row execute function lose_ack()`);
	await execute(sql`update workerd_signal set next_attempt_at=now()`);
	docker("start", container);
	await expect
		.poll(() => execute(sql`select is_called from acknowledgments`), eventually)
		.toEqual([{ is_called: true }]);
	docker("kill", "--signal=KILL", container);
	expect(
		await execute(
			sql`select deferred_name from workerd_signal where next_attempt_at>now() and attempts>0`,
		),
	).toEqual([{ deferred_name: `approval/${denied.approvalId}` }]);
	await execute(sql`drop function lose_ack() cascade`);
	docker("start", container);
	// Don't touch the lease or send any HTTP requests. Wait out the full minute.
	await expect.poll(pending, { interval: 500, timeout: 75_000 }).toHaveLength(0);
	expect(await turns(f)).toMatchObject([{ status: "waiting" }]);
	expect(await ledger(f)).toHaveLength(1);
	const suspended = {
		result: "Suspended",
		pending: false,
		approvals: [`approval/${denied.approvalId}`],
	};
	await expect.poll(() => journal(f), eventually).toEqual(suspended);
	origin = address();
	await ready();
	reconnect.resolve();
	for (const follower of followers) {
		await follower.waitFor("tool_call.updated");
		expect(follower.received.filter((item) => item.type === "tool_call.updated")).toHaveLength(1);
		await expect.poll(() => follower.resumed.length, eventually).toBeGreaterThan(0);
	}

	// Fail at COMMIT, after the operation queued its last decision and published events.
	await execute(sql`create function reject_commit() returns trigger language plpgsql as $$
		begin raise exception 'simulated decision rollback'; end $$`);
	await execute(sql`create constraint trigger reject_commit after insert on workerd_signal
		deferrable initially deferred for each row execute function reject_commit()`);
	await decide(f.asker, allowed, "allow_once", 500);
	await execute(sql`drop function reject_commit() cascade`);
	expect(await journal(f)).toEqual(suspended);
	expect(await pending()).toHaveLength(0);
	expect(await calls(f)).toMatchObject([
		{ approvalStatus: "pending" },
		{ approvalStatus: "denied" },
	]);
	expect(await turns(f)).toMatchObject([{ status: "waiting" }]);
	expect(await chats(f)).toEqual([{ title: "Chat" }]);
	expect(
		await onDatabase((db) =>
			db
				.select()
				.from(event)
				.where(and(eq(event.stream, `chat:${f.chatId}`), eq(event.type, "tool_call.updated"))),
		),
	).toHaveLength(1);

	await decide(f.asker, allowed, "allow_once");
	for (const follower of followers) {
		await follower.waitFor("turn.completed");
		expect(follower.received).toContainEqual(expect.objectContaining({ type: "message.delta" }));
		expect(follower.received).toContainEqual(
			expect.objectContaining({ type: "message.completed", content: FINAL_TEXT }),
		);
		expect(follower.received.map((item) => item.type)).not.toContain("reset");
	}
	await expect
		.poll(async () => (await ledger(f)).map((row) => row.outcome), eventually)
		.toEqual(["completed", "completed", "completed"]);
	const requests = await ledger(f);
	expect(requests.filter((row) => row.botId === f.botId).map((row) => row.step)).toEqual([0, 1]);
	expect(requests.filter((row) => row.botId === f.recipientBotId).map((row) => row.step)).toEqual([
		0,
	]);
	expect(await turns(f)).toMatchObject([{ status: "done" }]);
	await expect
		.poll(() => journal(f), eventually)
		.toEqual({
			result: "Complete",
			outcome: "Success",
			pending: false,
			approvals: [`approval/${denied.approvalId}`, `approval/${allowed.approvalId}`].sort(),
		});
	expect(await calls(f)).toMatchObject([
		{ status: "completed", approvalStatus: "allowed" },
		{ status: "completed", approvalStatus: "denied" },
	]);
	expect(await chats(f)).toEqual([{ title: START_CHAT_CALLS.allowed.title }, { title: "Chat" }]);
}, 125_000);

// The verifier connects through the loopback port. Only the app connects
// from the other container on the project's private network.
async function appConnections() {
	const [counts] = await onDatabase((db) =>
		db.execute<{ clients: number; listeners: number }>(
			sql`
				select count(*)::int as clients,
					count(*) filter (where query ilike 'listen %')::int as listeners
				from pg_stat_activity
				where datname=current_database() and backend_type='client backend'
					and client_addr <> inet_client_addr()`,
			"objects",
		),
	);
	if (!counts) throw new Error("Missing PostgreSQL connection counts");
	return counts;
}

it("shares the relay under load, recovers failed signal claims and releases idle streams", async () => {
	const f = await fixture();
	const otherChats = await Promise.all(Array.from({ length: 8 }, () => fixture()));
	const otherStatuses = () =>
		onDatabase((db) =>
			db
				.select({ status: turn.status })
				.from(turn)
				.where(
					inArray(
						turn.chatId,
						otherChats.map((chat) => chat.chatId),
					),
				),
		);
	const { allowed, denied } = await park(f);
	await expect.poll(appConnections, eventually).toEqual({ clients: 0, listeners: 0 });
	// The unmodified 100-connection database used to refuse the 25th stream.
	const followers = await Promise.all(
		Array.from({ length: 32 }, (_, i) => follow(f, i % 2 ? f.listener : f.asker)),
	);
	const live = await appConnections();
	console.log("PostgreSQL connections with 32 live SDK streams", live);
	expect(live.listeners).toBe(1);
	// One stream pool (10), better-auth (2) and room for the delivery alarm.
	expect(live.clients).toBeLessThanOrEqual(14);

	// Saturate the turn pools in unrelated workspaces while the subscriptions
	// stay open. The API must still be able to accept both decisions.
	await Promise.all(otherChats.map((other) => send(other, SLOW_MARKER)));
	await failTwoClaims();
	await Promise.all([decide(f.asker, allowed, "allow_once"), decide(f.asker, denied, "deny")]);
	let peak = live.clients;
	await expect
		.poll(
			async () => {
				peak = Math.max(peak, (await appConnections()).clients);
				return otherStatuses();
			},
			{ ...eventually, timeout: 30_000 },
		)
		.toEqual(otherChats.map(() => ({ status: "waiting" })));
	console.log("Peak sampled application connections during the turns", peak);
	// Even with all the pools busy, leave a quarter of the default database free.
	expect(peak).toBeLessThanOrEqual(75);
	// The ledger keeps the full intervals, even for requests between samples.
	const requests = (await Promise.all(otherChats.map(ledger))).flat();
	expect(requests).toMatchObject(otherChats.map(() => ({ outcome: "completed" })));
	for (const { startedAt } of requests) {
		const running = requests.filter(
			(row) => row.startedAt <= startedAt && row.endedAt && row.endedAt > startedAt,
		);
		expect(running.length).toBeLessThanOrEqual(4);
	}
	await Promise.all(followers.map((follower) => follower.waitFor("turn.completed")));
	await expect.poll(pending, eventually).toHaveLength(0);
	await checkClaimsRecovered();
	expect(await turns(f)).toMatchObject([{ status: "done" }]);
	expect(await chats(f)).toEqual([{ title: START_CHAT_CALLS.allowed.title }, { title: "Chat" }]);
	for (const follower of followers) {
		expect(follower.responses).toEqual([200]);
		expect(follower.received).toContainEqual(expect.objectContaining({ type: "message.delta" }));
	}
	await Promise.all(
		otherChats.map(async (other) => {
			const [current] = await turns(other);
			if (!current) throw new Error("Missing turn under load");
			await interrupt(other, current.id);
		}),
	);
	await expect.poll(pending, eventually).toHaveLength(0);
	await expect
		.poll(otherStatuses, eventually)
		.toEqual(otherChats.map(() => ({ status: "cancelled" })));

	// No further chat traffic or HTTP requests to reveal that the clients left.
	const start = Date.now();
	for (const follower of followers) follower.close();
	expect(await Promise.all(followers.map(({ ended }) => ended))).toEqual(
		followers.map(() => undefined),
	);
	await expect.poll(appConnections, { interval: 100, timeout: 5_000 }).toEqual({
		clients: 0,
		listeners: 0,
	});
	console.log("Time to release all stream connections in milliseconds", Date.now() - start);
});

it("ends a revoked session's stream with no further chat traffic", async () => {
	const f = await fixture();
	const listener = await follow(f, f.listener);
	await onDatabase((db) => db.delete(session).where(eq(session.token, f.listener.token)));
	expect(await listener.ended).toMatchObject({ _tag: "Unauthorized" });
	expect(listener.responses).toEqual([200, 401]);
});

it("ends a removed member's stream and interrupts a turn waiting for approval", async () => {
	const f = await fixture();
	const listener = await follow(f, f.listener);
	const asker = await follow(f, f.asker);
	const { allowed } = await park(f);
	await listener.waitFor("tool_call.started", 2);
	await request(
		f.asker,
		`/projects/${f.projectId}/members/${f.listener.memberId}`,
		204,
		undefined,
		"DELETE",
	);
	expect(await listener.ended).toMatchObject({ _tag: "NotFound" });
	await interrupt(f, allowed.turnId);
	await asker.waitFor("turn.completed");
	expect(asker.received).toContainEqual(
		expect.objectContaining({ type: "message.completed", status: "cancelled" }),
	);
	expect(listener.received.map((item) => item.type)).not.toContain("turn.completed");
	await expect.poll(pending, eventually).toHaveLength(0);
	expect(await turns(f)).toMatchObject([{ status: "cancelled" }]);
	await expect
		.poll(() => journal(f), eventually)
		.toMatchObject({ result: "Complete", pending: false });
	expect((await calls(f)).map((call) => call.approvalStatus)).toEqual(["denied", "denied"]);
	await decide(f.asker, allowed, "allow_once", 404);
	expect(await chats(f)).toEqual([{ title: "Chat" }]);
});

it("interrupts a streaming model request", async () => {
	const f = await fixture();
	await send(f, SLOW_MARKER);
	await expect.poll(() => ledger(f), eventually).toMatchObject([{ outcome: "started" }]);
	const [running] = await turns(f);
	if (!running) throw new Error("No running turn");
	await interrupt(f, running.id);
	await expect.poll(() => turns(f), eventually).toMatchObject([{ status: "cancelled" }]);
	expect(await ledger(f)).toMatchObject([{ outcome: "aborted" }]);
	expect(await calls(f)).toHaveLength(0);
});

it("repairs a committed start lost before workerd could send it", async () => {
	const f = await fixture();
	// Block the final commit in PostgreSQL. Once the session is executing
	// COMMIT, losing its client cannot run the after-commit callback.
	await execute(sql`create function hold_start() returns trigger language plpgsql as $$
		begin perform pg_advisory_xact_lock(74272); return new; end $$`);
	await execute(sql`create constraint trigger hold_start after update on lane
		deferrable initially deferred for each row when (new.state='starting')
		execute function hold_start()`);
	const block = holdTransaction(
		query((db) => db.execute(sql`select pg_advisory_xact_lock(74272)`, "objects")),
	);
	await block.held;
	const disconnected = send(f).catch((error: unknown) => error);
	await block.waitForWaiters(1, AbortSignal.timeout(5_000));
	docker("kill", "--signal=KILL", container);
	await block.release();
	expect(await disconnected).toBeInstanceOf(TypeError);
	await execute(sql`drop function hold_start() cascade`);
	expect(await execute(sql`select state from lane where subject=${f.chatId}`)).toEqual([
		{ state: "starting" },
	]);
	expect(await turns(f)).toHaveLength(0);
	docker("start", container);
	// Reconciliation uses the existing lane's 30-second starting timeout.
	await expect
		.poll(() => turns(f), { interval: 500, timeout: 45_000 })
		.toMatchObject([{ status: "waiting" }]);
	expect(await ledger(f)).toHaveLength(1);
	origin = address();
	await ready();
	const [waiting] = await turns(f);
	if (!waiting) throw new Error("Missing repaired turn");
	await interrupt(f, waiting.id);
	await expect.poll(() => journal(f), eventually).toMatchObject({ result: "Complete" });
});

it("replays an unfinished step after a hard stop without any new request", async () => {
	const f = await fixture();
	await send(f, SLOW_MARKER);
	await expect.poll(() => ledger(f), eventually).toMatchObject([{ outcome: "started" }]);
	docker("kill", "--signal=KILL", container);
	docker("start", container);
	// The engine's guard alarm for a lost execution is due after one minute.
	await expect
		.poll(() => turns(f), { interval: 500, timeout: 80_000 })
		.toMatchObject([{ status: "waiting" }]);
	origin = address();
	await ready();
	// With no provider response the first request has an unknown outcome.
	// The existing accounting service counts such requests after ten minutes.
	expect((await ledger(f)).map((row) => row.outcome)).toEqual(["started", "completed"]);
	const [allowed, denied] = await calls(f);
	if (!allowed || !denied) throw new Error("Missing approvals after replay");
	await Promise.all([decide(f.asker, allowed, "allow_once"), decide(f.asker, denied, "deny")]);
	await expect.poll(() => turns(f), eventually).toMatchObject([{ status: "done" }]);
	expect(await calls(f)).toHaveLength(2);
	expect(await chats(f)).toEqual([{ title: START_CHAT_CALLS.allowed.title }, { title: "Chat" }]);
}, 110_000);

it("resumes an approved turn after another member's turn releases its lane", async () => {
	const f = await fixture();
	const { allowed, denied } = await park(f);
	await send(f, SLOW_MARKER, f.listener);
	await expect
		.poll(() => ledger(f), eventually)
		.toMatchObject([{ outcome: "completed" }, { outcome: "started" }]);
	const second = (await turns(f)).find((row) => row.askerId === f.listener.memberId);
	if (!second) throw new Error("The listener did not get a turn");
	await Promise.all([decide(f.asker, allowed, "allow_once"), decide(f.asker, denied, "deny")]);
	await expect
		.poll(
			() =>
				execute(sql`select 1 from lane_request
		where lane_key=(select key from lane where subject=${f.chatId})`),
			eventually,
		)
		.toHaveLength(1);
	expect(await chats(f)).toEqual([{ title: "Chat" }]);
	await interrupt(f, second.id, f.listener);
	await expect
		.poll(async () => (await turns(f)).find((row) => row.id === allowed.turnId)?.status, eventually)
		.toBe("done");
	expect((await turns(f)).find((row) => row.id === second.id)?.status).toBe("cancelled");
	await expect
		.poll(() => execute(sql`select state from lane where subject=${f.chatId}`), eventually)
		.toEqual([{ state: "idle" }]);
	expect(await chats(f)).toEqual([{ title: START_CHAT_CALLS.allowed.title }, { title: "Chat" }]);
});

async function failTwoClaims() {
	// Fail two whole alarm sweeps in PostgreSQL. Subsequent sweeps must
	// resume on their own and deliver both withdrawals.
	await execute(sql`create sequence claims`);
	await execute(sql`create function fail_claim() returns trigger language plpgsql as $$
		begin
			if nextval('claims') <= 2 then raise exception 'simulated claim failure'; end if;
			return new;
		end $$`);
	await execute(sql`create trigger fail_claim before update on workerd_signal
		for each row when (new.attempts > old.attempts) execute function fail_claim()`);
}

async function checkClaimsRecovered() {
	expect(await execute(sql`select last_value>=4 as recovered from claims`)).toEqual([
		{ recovered: true },
	]);
	await execute(sql`drop function fail_claim() cascade`);
	await execute(sql`drop sequence claims`);
}

it("retries failed signal claims and withdraws both approvals when the asker steers", async () => {
	const f = await fixture();
	await park(f);
	await expect.poll(pending, eventually).toHaveLength(0);
	await failTwoClaims();
	await send(f, "Leave the other chats alone.");
	await expect.poll(() => turns(f), eventually).toMatchObject([{ status: "done" }]);
	await expect.poll(pending, eventually).toHaveLength(0);
	await checkClaimsRecovered();
	expect((await calls(f)).map((call) => call.approvalClosedBecause)).toEqual([
		"newMessage",
		"newMessage",
	]);
	expect(await chats(f)).toEqual([{ title: "Chat" }]);
});

const restorePostgres = async () => {
	docker("start", postgres);
	await expect
		.poll(() => docker("inspect", "--format", "{{.State.Health.Status}}", postgres), {
			interval: 250,
			timeout: 30_000,
		})
		.toBe("healthy");
};

const restartApp = () => {
	docker("start", container);
	origin = address();
};

it("recovers an acknowledged approval on an idle lane after losing PostgreSQL during authentication", async () => {
	const f = await fixture();
	const { allowed, denied } = await park(f);
	await decide(f.outsider, allowed, "allow_once", 404);
	await decide(f.asker, denied, "deny");
	await expect
		.poll(() => journal(f), eventually)
		.toMatchObject({
			result: "Suspended",
			pending: false,
			approvals: [`approval/${denied.approvalId}`],
		});
	const [waiting] = await turns(f);
	if (!waiting?.executionId) throw new Error("Missing waiting execution");
	const executionId = waiting.executionId;
	// Block only the new principal's fence, after both deferreds have
	// committed in SQLite. The outbox can no longer wake this execution.
	await execute(sql`create function hold_auth() returns trigger language plpgsql as $$
		begin perform pg_sleep(30); return new; end $$`);
	await execute(sql`create trigger hold_auth before update of execution_number on turn
		for each row execute function hold_auth()`);
	await decide(f.asker, allowed, "allow_once");
	await expect
		.poll(
			() =>
				execute(sql`select 1 from pg_stat_activity
		where wait_event='PgSleep' and query like '%execution_number%'`),
			eventually,
		)
		.toHaveLength(1);
	await expect.poll(pending, eventually).toHaveLength(0);
	const acknowledged = {
		result: "Suspended",
		pending: true,
		approvals: [`approval/${denied.approvalId}`, `approval/${allowed.approvalId}`].sort(),
	};
	expect(executionJournal(executionId)).toEqual(acknowledged);
	expect(await execute(sql`select state from lane where subject=${f.chatId}`)).toEqual([
		{ state: "idle" },
	]);
	docker("stop", "--timeout", "5", postgres);
	// Leave the database offline through more than one failed connection.
	await delay(5_000);
	expect(executionJournal(executionId)).toEqual(acknowledged);
	docker("kill", container);
	await restorePostgres();
	await execute(sql`drop function hold_auth() cascade`);
	restartApp();
	await expect.poll(() => turns(f), eventually).toMatchObject([{ status: "done", executionId }]);
	const [done] = await turns(f);
	expect(done?.executionNumber).toBeGreaterThan(waiting.executionNumber);
	await expect
		.poll(() => executionJournal(executionId), eventually)
		.toEqual({
			...acknowledged,
			result: "Complete",
			outcome: "Success",
			pending: false,
		});
	expect(await calls(f)).toMatchObject([
		{ status: "completed", approvalStatus: "allowed" },
		{ status: "completed", approvalStatus: "denied" },
	]);
	expect(await chats(f)).toEqual([{ title: START_CHAT_CALLS.allowed.title }, { title: "Chat" }]);
	expect(await pending()).toHaveLength(0);
});

it("keeps the one-minute guard wake durable across a PostgreSQL outage and another hard stop", async () => {
	const f = await fixture();
	await send(f, SLOW_MARKER);
	await expect.poll(() => ledger(f), eventually).toMatchObject([{ outcome: "started" }]);
	const [running] = await turns(f);
	if (!running?.executionId) throw new Error("Missing running execution");
	const executionId = running.executionId;
	docker("kill", container);
	restartApp();
	await ready();
	const inFlight = { result: null, pending: true, approvals: [] };
	expect(executionJournal(executionId)).toEqual(inFlight);
	docker("stop", "--timeout", "5", postgres);
	// The pinned runtime arms its guard one minute after starting the step.
	await delay(68_000);
	expect(executionJournal(executionId)).toEqual(inFlight);
	docker("kill", container);
	await restorePostgres();
	await execute(sql`update lane set updated_at=now()-interval '11 minutes'
		where subject=${f.chatId}`);
	restartApp();
	await expect
		.poll(() => turns(f), { interval: 500, timeout: 80_000 })
		.toMatchObject([{ status: "waiting", executionId }]);
	await expect
		.poll(() => journal(f), eventually)
		.toMatchObject({ result: "Suspended", pending: false });
	expect((await ledger(f)).map((row) => row.outcome)).toEqual(["started", "completed"]);
	expect(await calls(f)).toHaveLength(2);
	await interrupt(f, running.id);
	await expect.poll(() => turns(f), eventually).toMatchObject([{ status: "cancelled" }]);
	await expect.poll(pending, eventually).toHaveLength(0);
	expect(await chats(f)).toEqual([{ title: "Chat" }]);
}, 190_000);

it("repairs terminal failures, honors a cancellation and hands off only the failed turn's lane", async () => {
	const [waiting, queued, stopped] = await Promise.all([fixture(), fixture(), fixture()]);
	const { allowed } = await park(waiting);
	// A permanent query failure followed by a failure of the usual ending
	// leaves a genuine Complete(Failure) in SQLite. Keep the ending blocked
	// until restart, including when the alarm finds it first.
	await execute(sql`create function reject_turn() returns trigger language plpgsql as $$
		begin raise exception 'simulated permanent failure'; end $$`);
	await execute(sql`create trigger reject_auth before update of execution_number on turn
		for each row execute function reject_turn()`);
	await execute(sql`create trigger reject_ending before update of status on turn
		for each row when (new.status in ('failed','cancelled')) execute function reject_turn()`);
	await decide(waiting.asker, allowed, "allow_once");
	await send(queued);
	await send(stopped);
	const terminal = { result: "Complete", outcome: "Failure", pending: false };
	for (const f of [waiting, queued, stopped]) {
		await expect.poll(() => journal(f), eventually).toMatchObject(terminal);
	}
	await expect.poll(pending, eventually).toHaveLength(0);
	const [cancel] = await turns(stopped);
	if (!cancel) throw new Error("Missing interrupted turn");
	await interrupt(stopped, cancel.id);
	expect(await turns(stopped)).toMatchObject([{ status: "running", endRequested: "interrupted" }]);
	await execute(sql`drop trigger reject_auth on turn`);
	await send(queued, "Next question.", queued.listener);
	expect(await turns(queued)).toHaveLength(1);
	await send(waiting, SLOW_MARKER, waiting.listener);
	await expect
		.poll(() => ledger(waiting), eventually)
		.toMatchObject([{ outcome: "completed" }, { outcome: "started" }]);
	docker("kill", container);
	const owner = (await turns(waiting)).find((row) => row.askerId === waiting.listener.memberId);
	if (!owner) throw new Error("Missing new owner");
	await execute(sql`drop function reject_turn() cascade`);
	// Exercise the stale lane check in the very same sweep as the repair.
	await execute(sql`update turn set updated_at=now()-interval '11 minutes'
		where chat_id in (${queued.chatId}, ${stopped.chatId})`);
	await execute(sql`update lane set updated_at=now()-interval '11 minutes'
		where subject in (${queued.chatId}, ${stopped.chatId})`);
	restartApp();

	const firstTurn = async (f: Fixture) =>
		(await turns(f)).find((row) => row.askerId === f.asker.memberId);
	for (const f of [waiting, queued]) {
		await expect
			.poll(() => firstTurn(f), eventually)
			.toMatchObject({ status: "failed", retrying: false, error: expect.any(String) });
		const failures = await execute(
			sql`select payload from event where stream=${`chat:${f.chatId}`} and type='message.failed'`,
		);
		expect(failures).toHaveLength(1);
		expect(await chats(f)).toEqual([{ title: "Chat" }]);
	}
	expect(await calls(waiting)).toMatchObject([
		{ status: "failed", approvalStatus: "allowed" },
		{ status: "failed", approvalStatus: "denied", approvalClosedBecause: "replyFailed" },
	]);
	expect(await execute(sql`select execution_id from lane where subject=${waiting.chatId}`)).toEqual(
		[{ execution_id: owner.executionId }],
	);
	await expect
		.poll(() => turns(stopped), eventually)
		.toMatchObject([{ status: "cancelled", error: null }]);
	await expect.poll(() => turns(queued), eventually).toHaveLength(2);
	const follower = (await turns(queued)).find((row) => row.askerId === queued.listener.memberId);
	if (!follower) throw new Error("Missing queued turn");
	await expect
		.poll(
			async () => (await turns(queued)).find((row) => row.id === follower.id)?.status,
			eventually,
		)
		.toBe("waiting");
	await interrupt(queued, follower.id, queued.listener);
	await interrupt(waiting, owner.id, waiting.listener);
	for (const f of [waiting, queued]) {
		await expect
			.poll(
				async () => (await turns(f)).find((row) => row.askerId === f.listener.memberId)?.status,
				eventually,
			)
			.toBe("cancelled");
	}
	await expect.poll(pending, eventually).toHaveLength(0);
});
