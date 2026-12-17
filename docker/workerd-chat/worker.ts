import { DurableObject } from "cloudflare:workers";
import type {
	DurableObjectNamespace,
	DurableObjectState,
	ExportedHandler,
	Request,
} from "@cloudflare/workers-types";

import { Schema } from "effect";
import { type MemberParticipant, newMessageSchema } from "../../packages/contracts/src/messages.ts";
import { approvalsContracts } from "../../packages/contracts/src/operations/approvals.ts";
import { uuidSchema } from "../../packages/contracts/src/uuid.ts";
import {
	type Actor,
	mayInProject,
	type ProjectFacts,
} from "../../packages/core/src/authorization/permissions.ts";
import { type Chat, Chats, type Delivery } from "./chat.ts";
import { root } from "./turn.ts";

declare const Response: typeof import("@cloudflare/workers-types").Response;
declare const ReadableStream: typeof import("@cloudflare/workers-types").ReadableStream;

export { Chat } from "./chat.ts";

export type Bindings = {
	WORKSPACE: DurableObjectNamespace<Workspace>;
	CHATS: DurableObjectNamespace<Chat>;
	OWNER_KEY: string | null;
	MEMBER_KEY: string | null;
	OUTSIDER_KEY: string | null;
	FAULT: string | null;
	SPLIT: string | null;
};

const members = [
	{
		id: "019a0000-0000-7000-8000-000000000003",
		name: "Sam",
		workspaceRole: "owner",
		projectRole: "manager",
		key: "OWNER_KEY",
	},
	{
		id: "019a0000-0000-7000-8000-000000000004",
		name: "Lee",
		workspaceRole: "editor",
		projectRole: "contributor",
		key: "MEMBER_KEY",
	},
	{
		id: "019a0000-0000-7000-8000-000000000005",
		name: "Kim",
		workspaceRole: "editor",
		projectRole: null,
		key: "OUTSIDER_KEY",
	},
] as const;

const sessionLifetimeMs = 60 * 60 * 1000;
const hash = async (value: string) =>
	new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))).toHex();
const status = (code: number) => new Response(null, { status: code });
const decodeId = Schema.decodeUnknownOption(uuidSchema);
function projectFor(member: (typeof members)[number], inProject: number): ProjectFacts {
	return {
		projectRole: inProject === 1 ? member.projectRole : null,
		personalMemberId: null,
		defaultOf: null,
	};
}

export class Workspace extends DurableObject<Bindings> {
	#sql = this.ctx.storage.sql;
	#local?: Chats;

	constructor(ctx: DurableObjectState, env: Bindings) {
		super(ctx, env);
		this.#sql.exec(`
			CREATE TABLE IF NOT EXISTS layout (singleton INTEGER PRIMARY KEY, split INTEGER NOT NULL);
			CREATE TABLE IF NOT EXISTS chat (
				id TEXT PRIMARY KEY, title TEXT NOT NULL, admission TEXT, published INTEGER NOT NULL
			);
			CREATE TABLE IF NOT EXISTS session (digest TEXT PRIMARY KEY, memberId TEXT NOT NULL, expires INTEGER NOT NULL);
			CREATE TABLE IF NOT EXISTS member (id TEXT PRIMARY KEY, inProject INTEGER NOT NULL);
		`);
		const split = env.SPLIT === "1" ? 1 : 0;
		this.#sql.exec("INSERT OR IGNORE INTO layout VALUES(1, ?)", split);
		if (this.#sql.exec("SELECT split FROM layout").one().split !== split)
			throw new Error("Use a fresh volume for a different layout");
		if (!split)
			this.#local = new Chats(ctx, env, (asker, id, title) => {
				if (!this.#mayChange(asker)) return false;
				this.#sql.exec("INSERT INTO chat VALUES(?,?,NULL,1)", id, title);
				return true;
			});
		this.#sql.exec("INSERT OR IGNORE INTO chat VALUES(?, ?, NULL, 1)", root, "Proof");
		for (const member of members)
			this.#sql.exec(
				"INSERT OR IGNORE INTO member VALUES (?, ?)",
				member.id,
				member.projectRole === null ? 0 : 1,
			);
	}

	override async alarm() {
		await this.#local?.alarm();
	}

	#chats(id: string) {
		return this.#local ?? this.env.CHATS.getByName(id).chats;
	}

	#mayChange(asker: string) {
		const [grant] = this.#sql
			.exec<{ inProject: number }>("SELECT inProject FROM member WHERE id=?", asker)
			.toArray();
		const member = members.find((member) => member.id === asker);
		if (!grant || !member) return false;
		return mayInProject(
			{ memberId: asker, workspaceRole: member.workspaceRole },
			"project.change",
			projectFor(member, grant.inProject),
		);
	}

	// Serialize admission with project removal. Once accepted, a retry can
	// finish the same brief even if the asker has since lost reach.
	async startBrief(delivery: Delivery) {
		if (this.#local) throw new Error("Separate delivery requires split chats");
		if (this.env.FAULT === "reject-child") throw new Error("Simulated child refusal");
		const { chatId, title, callId, asker, brief } = delivery;
		const admission = await hash(JSON.stringify([callId, asker, title, brief]));
		const [prior] = this.#sql
			.exec<{ admission: string | null }>("SELECT admission FROM chat WHERE id=?", chatId)
			.toArray();
		if (prior) {
			if (prior.admission !== admission) throw new Error("Conflicting chat admission");
		} else {
			if (!this.#mayChange(asker)) return "revoked";
			this.#sql.exec("INSERT INTO chat VALUES(?, ?, ?, 0)", chatId, title, admission);
		}
		const result = await this.env.CHATS.getByName(chatId).chats.startBrief(delivery);
		this.#sql.exec("UPDATE chat SET published=1 WHERE id=?", chatId);
		return result;
	}

	async #login(secret: string) {
		const keys = await Promise.all(
			members.map(async (member) => {
				const key = this.env[member.key];
				return key && /^[a-f0-9]{64}$/.test(key) ? hash(key) : null;
			}),
		);
		const member = members[keys.indexOf(await hash(secret))];
		if (!member) return status(401);
		const token = crypto.getRandomValues(new Uint8Array(32)).toHex();
		const digest = await hash(token);
		this.#sql.exec("DELETE FROM session WHERE expires <= ?", Date.now());
		this.#sql.exec(
			"INSERT INTO session VALUES(?,?,?)",
			digest,
			member.id,
			Date.now() + sessionLifetimeMs,
		);
		return Response.json(
			{ token, memberId: member.id },
			{ headers: { "cache-control": "no-store" } },
		);
	}

	#access(digest: string) {
		const [row] = this.#sql
			.exec<{ memberId: string; inProject: number }>(
				"SELECT memberId, inProject FROM session JOIN member ON member.id=session.memberId WHERE digest=? AND expires>?",
				digest,
				Date.now(),
			)
			.toArray();
		const member = members.find((m) => m.id === row?.memberId);
		if (!member || !row) return 401;
		const actor: Actor = { memberId: member.id, workspaceRole: member.workspaceRole };
		const project = projectFor(member, row.inProject);
		if (!mayInProject(actor, "project.read", project)) return 404;
		const handle = member.name.toLowerCase();
		const participant: MemberParticipant = {
			kind: "member",
			id: member.id,
			name: member.name,
			handle,
			email: `${handle}@example.org`,
			image: null,
		};
		return { actor, participant, project };
	}

	// Select the events first, then check current reach at the object that
	// owns it. A delayed result can't carry later data under an earlier grant.
	async #follow(digest: string, chatId: string, last: string | null) {
		if (last !== null && (!/^\d+$/.test(last) || !Number.isSafeInteger(Number(last))))
			return status(400);
		let cursor = last === null ? null : Number(last);
		const chat = this.#chats(chatId);
		const initial = await chat.events(chatId, cursor);
		let first: typeof initial | null = initial;

		const encoder = new TextEncoder();
		const allowed = () => typeof this.#access(digest) !== "number";
		return new Response(
			new ReadableStream<Uint8Array>({
				async pull(controller) {
					const events = first ?? (await chat.events(chatId, cursor));
					first = null;
					if (!allowed()) return controller.close();
					let page = "";
					for (const event of events) {
						page += `id: ${event.seq}\ndata: ${event.data}\n\n`;
						cursor = event.seq;
					}
					controller.enqueue(encoder.encode(page || ": heartbeat\n\n"));
				},
			}),
			{ headers: { "content-type": "text/event-stream", "cache-control": "no-store" } },
		);
	}

	override async fetch(request: Request) {
		const { pathname, searchParams } = new URL(request.url);
		const bearer = /^Bearer ([a-f0-9]{64})$/.exec(request.headers.get("authorization") ?? "")?.[1];
		if (!bearer) return status(401);
		const { method } = request;
		if (method === "POST" && pathname === "/api/session") return this.#login(bearer);
		const digest = await hash(bearer);
		if (method === "DELETE" && pathname === "/api/session") {
			this.#sql.exec("DELETE FROM session WHERE digest = ?", digest);
			return status(204);
		}
		let body: unknown;
		if (request.body && request.headers.get("content-length") !== "0") {
			const length = request.headers.get("content-length");
			if (!length || Number(length) > 128 * 1024) return status(413);
			try {
				body = await request.json();
			} catch {
				return status(400);
			}
		}
		const access = this.#access(digest);
		if (typeof access === "number") return status(access);
		const { actor, participant, project } = access;
		if (method === "DELETE" && pathname === `/api/project/members/${members[1].id}`) {
			if (
				!mayInProject(actor, "project.members.manage", project) ||
				participant.id === members[1].id
			)
				return status(403);
			this.#sql.exec("UPDATE member SET inProject=0 WHERE id=?", members[1].id);
			return status(204);
		}
		if (method === "GET" && pathname === "/api/project/search" && this.#local) {
			const phrase = searchParams.get("q")?.trim();
			if (!phrase || phrase.length > 128) return status(400);
			// All chats here belong to the one project just authorized.
			return Response.json(this.#local.search(null, phrase));
		}
		const route = /^\/api\/chats\/([^/]+)(\/.*)?$/.exec(pathname);
		const id = decodeId(route?.[1]);
		if (id._tag === "None") return status(404);
		const chatId = id.value;
		const [chatRow] = this.#sql
			.exec<{ title: string }>("SELECT title FROM chat WHERE id = ? AND published=1", chatId)
			.toArray();
		if (!chatRow) return status(404);
		const chat = this.#chats(chatId);
		const path = route?.[2] ?? "";
		if (method === "GET") {
			if (path === "/events")
				return this.#follow(digest, chatId, request.headers.get("last-event-id"));
			if (path === "/search") {
				const phrase = searchParams.get("q")?.trim();
				if (!phrase || phrase.length > 128) return status(400);
				const result = await chat.search(chatId, phrase);
				const current = this.#access(digest);
				return typeof current === "number" ? status(current) : Response.json(result);
			}
			if (path) return status(404);
			const view = await chat.view(chatId, chatRow.title);
			const current = this.#access(digest);
			if (typeof current === "number") return status(current);
			return Response.json(view);
		}
		if (method !== "POST") return status(404);
		if (path === "/messages") {
			const input = Schema.decodeUnknownOption(newMessageSchema)(body);
			if (input._tag === "None" || input.value.attachments?.length || input.value.replyTo)
				return status(400);
			const result = await chat.send(chatId, participant, input.value);
			return result.message
				? Response.json(result.message, { status: result.status })
				: status(result.status);
		}
		if (path === "/approvals") {
			const input = Schema.decodeUnknownOption(approvalsContracts["approvals.decide"].input)(body);
			if (input._tag === "None") return status(400);
			return status(await chat.decide(chatId, participant, input.value));
		}
		const turn = decodeId(/^\/turns\/([^/]+)\/interrupt$/.exec(path)?.[1]);
		if (turn._tag === "None") return status(404);
		return status(
			await chat.interrupt(
				chatId,
				participant.id,
				mayInProject(actor, "project.update", project),
				turn.value,
			),
		);
	}
}

export default {
	fetch(request, env) {
		if (new URL(request.url).pathname === "/health") return Response.json({ root });
		return env.WORKSPACE.getByName("proof").fetch(request);
	},
} satisfies ExportedHandler<Bindings>;
