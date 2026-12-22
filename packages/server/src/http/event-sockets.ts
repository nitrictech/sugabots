import type {
	DurableObjectState,
	WebSocketPair as Sockets,
	WebSocket,
	Response as WorkerResponse,
} from "@cloudflare/workers-types";
import { chatStream, userStream, workspaceStream } from "@sugabots/contracts";
import { API_BASE_PATH } from "@sugabots/contracts/http/base-path";
import type { EventBus } from "@sugabots/core/database/events/bus";
import { Clock, Effect } from "effect";
import { profileOf } from "../partition/identity.ts";
import {
	admissionHeader,
	eventSocketHeader,
	streamBufferBytes,
	streamPingMs,
} from "../partition/protocol.ts";
import { resumeFrom } from "../routes/event-streams/routes.ts";

declare const WebSocketPair: typeof Sockets;
declare const Response: typeof WorkerResponse;

interface Subscription {
	userId: string;
	session: string;
	chat?: string;
	cursor?: string;
}

interface Active {
	lastEvent: number;
	opening?: Promise<void>;
	reader?: ReadableStreamDefaultReader<Uint8Array>;
}

// Stay subscribed while events are flowing. After two quiet ping periods,
// release the proof, subscriptions and timers so the object can hibernate.
const quietMs = 2 * streamPingMs;
const sessionTag = (id: string) => `session:${id}`;
const reachTag = "reach";
const decoder = new TextDecoder();

/**
 * The gateway owns the public SSE stream. Between it and the object
 * only, a hibernatable socket holds the last cursor and ids. The attachment
 * contains neither a bearer token nor a cached decision about access.
 * Every resume goes through the same authenticated event route and starts
 * with a fresh proof, session check and replay from the committed log.
 */
export class EventSockets {
	readonly #ctx: DurableObjectState;
	readonly #workspace: string | undefined;
	readonly #handler: (request: Request) => Promise<Response>;
	readonly #clock = Effect.runSync(Clock.Clock);
	readonly #active = new Map<WebSocket, Active>();

	constructor(
		ctx: DurableObjectState,
		workspace: string | undefined,
		handler: (request: Request) => Promise<Response>,
	) {
		this.#ctx = ctx;
		this.#workspace = workspace;
		this.#handler = handler;
	}

	accept(
		response: Response,
		identity: { userId: string; session: string },
		chat: string | undefined,
		since: string | null,
		lifetimeMs?: number,
	): WorkerResponse {
		const reader = response.body?.getReader();
		if (!reader) throw new Error("Missing event stream");
		const [client, socket] = Object.values(new WebSocketPair()) as [WebSocket, WebSocket];
		const subscription: Subscription = {
			userId: identity.userId,
			session: identity.session,
			chat,
			cursor: resumeFrom(since ?? undefined)?.toString(),
		};
		this.#ctx.acceptWebSocket(socket, [
			this.#workspace
				? chat
					? chatStream(chat)
					: workspaceStream(this.#workspace)
				: userStream(identity.userId),
			sessionTag(identity.session),
			...(this.#workspace ? [reachTag] : []),
		]);
		socket.serializeAttachment(subscription);
		const active = { lastEvent: this.#clock.currentTimeMillisUnsafe(), reader };
		this.#active.set(socket, active);
		void this.#read(socket, subscription, active, reader);
		const headers = new Headers(response.headers);
		if (lifetimeMs !== undefined) headers.set(eventSocketHeader, String(lifetimeMs));
		return new Response(null, { status: 101, headers, webSocket: client });
	}

	resume: EventBus.Resume = (stream, event) => {
		if (event.type === "session.ended" && typeof event.sessionId === "string") {
			for (const socket of this.#ctx.getWebSockets(sessionTag(event.sessionId))) this.close(socket);
			return;
		}
		// A changed project or bot may narrow reach for any chat in this
		// workspace. A regular chat event wakes only that chat's listeners.
		const tag = event.type === "reach.changed" ? reachTag : stream;
		const opening: Promise<void>[] = [];
		for (const socket of this.#ctx.getWebSockets(tag)) {
			if (socket.readyState !== 1) continue;
			const now = this.#clock.currentTimeMillisUnsafe();
			const active = this.#active.get(socket);
			if (active) {
				active.lastEvent = now;
				if (active.opening) opening.push(active.opening);
				continue;
			}
			const next: Active = { lastEvent: now };
			this.#active.set(socket, next);
			next.opening = this.#reopen(socket, next).catch(() => this.close(socket));
			this.#ctx.waitUntil(next.opening);
			opening.push(next.opening);
		}
		return opening.length ? Promise.all(opening).then(() => {}) : undefined;
	};

	async #reopen(socket: WebSocket, active: Active) {
		const saved = socket.deserializeAttachment() as Subscription;
		const headers = new Headers();
		let target = "me";
		if (this.#workspace) {
			const profile = profileOf(this.#ctx.storage.sql, saved.userId, "local_profile");
			target = saved.chat ? `chats/${saved.chat}` : `workspaces/${this.#workspace}`;
			headers.set(
				admissionHeader,
				encodeURIComponent(JSON.stringify({ session: saved.session, profile })),
			);
		} else {
			// Run the directory's own session middleware on a new local request.
			// This token never goes on the socket or to another Worker.
			const [session] = this.#ctx.storage.sql
				.exec<{ token: string }>(
					"select token from session where id=? and user_id=? and expires_at>?",
					saved.session,
					saved.userId,
					this.#clock.currentTimeMillisUnsafe(),
				)
				.toArray();
			if (!session) return this.close(socket);
			headers.set("authorization", `Bearer ${session.token}`);
		}
		if (saved.cursor) headers.set("last-event-id", saved.cursor);
		const response = await this.#handler(
			new Request(`https://internal.invalid${API_BASE_PATH}/${target}/events`, { headers }),
		);
		if (!response.ok || !response.body || this.#active.get(socket) !== active) {
			await response.body?.cancel();
			this.close(socket);
			return;
		}
		active.opening = undefined;
		active.reader = response.body.getReader();
		void this.#read(socket, saved, active, active.reader);
	}

	async #read(
		socket: WebSocket,
		saved: Subscription,
		active: Active,
		reader: ReadableStreamDefaultReader<Uint8Array>,
	) {
		try {
			while (this.#active.get(socket) === active) {
				const { done, value } = await reader.read();
				if (done || this.#active.get(socket) !== active) break;
				// The in-process handler emits one complete SSE frame at a
				// time. No network or decoder may split it before this point.
				const frame = decoder.decode(value);
				if (frame.startsWith(":")) {
					if (this.#clock.currentTimeMillisUnsafe() - active.lastEvent < quietMs) continue;
					this.#active.delete(socket);
					await reader.cancel();
					return;
				}
				if (socket.bufferedAmount > streamBufferBytes) break;
				socket.send(frame);
				if (frame.startsWith("id: ")) {
					saved.cursor = frame.slice(4, frame.indexOf("\n"));
					socket.serializeAttachment(saved);
				}
			}
		} catch {
			// Revocation, expiry or an interrupted stream. Clients reconnect
			// from the last SSE id they actually received.
		}
		if (this.#active.get(socket) === active) this.close(socket);
	}

	close(socket: WebSocket) {
		const active = this.#active.get(socket);
		this.#active.delete(socket);
		if (active?.reader) this.#ctx.waitUntil(active.reader.cancel().catch(() => {}));
		if (socket.readyState < 2) socket.close(1000, "Stream ended");
	}
}
