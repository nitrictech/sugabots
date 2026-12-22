import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { streamPingMs } from "../../packages/server/src/partition/protocol.ts";
import { follow } from "./events.mjs";
import { client, createProject } from "./installation.mjs";
import { modelProvider } from "./model.mjs";
import { eventually, standalone } from "./standalone.mjs";

export async function checkIdle() {
	const server = await standalone({ meter: true });
	const model = await modelProvider();
	const streams = [];
	try {
		await server.start();
		const { origin } = server;
		const { owner, json, projectPath, space } = await createProject(origin, model);
		const [{ id }] = await json("/workspaces");
		const editor = client(origin);
		const { user } = await editor.register("Jules");
		const invite = await json(`${space}/invitations`, { email: user.email, role: "member" }, 201);
		await editor.json(`/invitations/${invite.id}/accept`, {});
		await json(`${projectPath}/members`, { memberId: user.id }, 204);
		const start = async () => {
			const { chat } = await json(
				`${projectPath}/chats`,
				{ message: "Hello", retryKey: crypto.randomUUID() },
				201,
			);
			const path = `/chats/${chat.id}`;
			await eventually(
				() => json(path),
				(r) => r.messages.at(-1)?.status === "complete",
				"first reply",
			);
			return path;
		};
		const a = await start();
		const b = await start();
		const c = await start();
		const subscribe = async (who, path) => {
			const stream = await follow(who, path, undefined, 120_000);
			streams.push(stream);
			await eventually(
				() => stream.events,
				(events) => events.some((e) => e.event.type === "ready"),
				"ready",
			);
			return stream;
		};
		const chat = await subscribe(owner, a);
		const typing = await subscribe(owner, b);
		const durable = await subscribe(owner, c);
		const revoked = await subscribe(editor, a);
		const workspace = await subscribe(owner, space);
		const member = await subscribe(owner, "/me");
		const ending = await subscribe(editor, "/me");
		async function meter() {
			const response = await fetch(`${origin}/api/__meter?workspace=${id}`);
			const { directory, workspaces } = await response.json();
			return {
				workspace: workspaces[id].instance,
				directory: directory.instance,
				directoryAlarm: directory.alarm,
				sockets: workspaces[id].sockets + directory.sockets,
			};
		}
		const before = await meter();
		assert.equal(before.sockets, streams.length);

		const clientId = crypto.randomUUID();
		const presence = (sequence) =>
			editor.json("/notifications/presence", { clientId, sequence, chatId: null }, 204, "PUT");
		await presence(1);
		// An event just after the first frame can leave the listener a few
		// milliseconds short of two full quiet periods at the second ping.
		// Allow the third, then leave a full idle interval before each probe.
		// Probing continuously would itself prevent hibernation.
		await delay(3 * streamPingMs);
		const after = await eventually(
			async () => {
				await delay(streamPingMs);
				return meter();
			},
			(value) => value.workspace !== before.workspace && value.directory !== before.directory,
			"directory and workspace hibernation",
			2 * streamPingMs,
		);
		assert.equal(after.sockets, streams.length);
		await presence(2);
		await eventually(
			() => ending.events,
			(events) => events.some(({ event }) => event.type === "presence" && event.sequence === 2),
			"presence after hibernation",
		);
		assert.equal(
			(await meter()).directoryAlarm,
			after.directoryAlarm,
			"presence should not schedule an alarm",
		);
		await owner.json("/notifications/test", {}, 204);
		await eventually(
			() => member.events,
			(events) => events.some((e) => e.event.tag === "test"),
			"first notification",
		);
		assert.equal(member.events.filter((e) => e.event.tag === "test").length, 1);
		await editor.json(`${b}/typing`, {}, 204);
		await eventually(
			() => typing.events,
			(events) => events.some((e) => e.event.type === "member.typing"),
			"first transient event",
		);
		await json(
			`${c}/messages`,
			{ message: "Wake from a durable event", retryKey: crypto.randomUUID() },
			201,
		);
		await eventually(
			() => durable.events,
			(events) => events.some((e) => e.event.type === "message.completed"),
			"first durable chat event",
		);
		assert.equal(durable.events.filter((e) => e.event.type === "message.completed").length, 1);
		await json(`${projectPath}/members/${user.id}`, undefined, 204, "DELETE");
		await revoked.ended;
		await editor.json("/auth/sign-out", {}, 200);
		await ending.ended;
		assert.equal(revoked.events.filter((e) => e.event.type === "message.completed").length, 0);
		await json(`${a}/messages`, { message: "After idle", retryKey: crypto.randomUUID() }, 201);
		await eventually(
			() => chat.events,
			(events) => events.some((e) => e.event.type === "message.completed"),
			"reply on restored subscription",
		);
		assert.equal(chat.events.filter((e) => e.event.type === "message.completed").length, 1);
		assert.ok(workspace.events.some((e) => e.event.type === "reach.changed"));
		for (const stream of streams) {
			const ids = stream.events.map((e) => e.id).filter(Boolean);
			assert.equal(new Set(ids).size, ids.length, JSON.stringify(ids));
		}
		await Promise.all(streams.map((stream) => stream.close()));
		// A TCP disconnect may become visible only on the next write.
		await eventually(meter, (r) => r.sockets === 0, "all streams released", 2 * streamPingMs);
		console.log(
			"Seven streams survived directory and workspace eviction, resumed notifications, typing and replies, and rechecked removal and sign-out",
		);
	} catch (error) {
		console.error(server.log().slice(-1900));
		throw error;
	} finally {
		await Promise.allSettled(streams.map((stream) => stream.close()));
		await server.close();
		model.close();
	}
}
if (import.meta.main) await checkIdle();
