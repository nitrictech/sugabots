import { constants as httpStatus } from "node:http2";
import { hostname } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { API_BASE_PATH } from "@sugabots/contracts/http";
import {
	LINKED_COMPUTER_HELLO_TIMEOUT_MS,
	LINKED_COMPUTER_LINK_PATH,
	LINKED_COMPUTER_MAX_CONCURRENT_REQUESTS,
	LINKED_COMPUTER_MAX_RESPONSE_BYTES,
	LINKED_COMPUTER_PING_INTERVAL_MS,
	type LinkedComputerRegistration,
	type LinkedComputerToServer,
	linkedComputerCloseCodes,
	linkedComputerNameSchema,
	linkedComputerRegisteredSchema,
	type ServerToLinkedComputer,
	serverToLinkedComputerSchema,
} from "@sugabots/contracts/linked-computers";
import { Option, Schema } from "effect";
import type { Session } from "electron";
import { currentSignIn } from "./account.ts";

/** How long the server may stay silent, while the app pings it, before the link counts as dead. */
const LINK_SILENCE_LIMIT_MS = 2 * LINKED_COMPUTER_PING_INTERVAL_MS;

/** How long, from opening the link, the server has to answer `hello` with `ready` before the app tries again. */
const HANDSHAKE_TIMEOUT_MS = 2 * LINKED_COMPUTER_HELLO_TIMEOUT_MS;

/** How long registering, with its checks of who the session is signed in as, may take before the app tries again. */
const REGISTRATION_TIMEOUT_MS = 15_000;

const FIRST_RETRY_DELAY_MS = 1_000;
const MAX_RETRY_DELAY_MS = 30_000;

/** How long a link must stay ready before the next retry starts from the first delay again. */
const STABLE_LINK_MS = 30_000;

/** How long after the gateway's tools change the app tells the server, so a burst of changes is told once. */
const TOOLS_CHANGED_DELAY_MS = 500;

/** How much may wait in the socket's send buffer before the app holds back further body chunks. */
const MAX_BUFFERED_BYTES = 1024 * 1024;

/** The most bytes of a response body one `body` frame carries. */
const MAX_BODY_FRAME_BYTES = 256 * 1024;

/**
 * The most the socket's send buffer may hold, any frame included. A server
 * that stopped reading would otherwise have the app keep every frame in
 * memory, so a link past it is given up on and opened again.
 */
const MAX_QUEUED_BYTES = 4 * 1024 * 1024;
const BUFFER_DRAIN_POLL_MS = 20;

/** A WebSocket close code for a close nothing went wrong in. */
const NORMAL_CLOSURE = 1000;

/** What `new Request` needs for an address; only the path of a linked request is read. */
const REQUEST_BASE_URL = "http://localhost";

/** The name a machine registers with when its hostname isn't a valid one. */
const FALLBACK_MACHINE_NAME = "Computer";

const decodeRegistered = Schema.decodeUnknownOption(linkedComputerRegisteredSchema);
const decodeFrame = Schema.decodeUnknownOption(Schema.fromJsonString(serverToLinkedComputerSchema));
const isMachineName = Schema.is(linkedComputerNameSchema);

/** Whether a link is open, being opened, or stopped and why. */
export type LinkStatus =
	| { readonly kind: "connecting" }
	| { readonly kind: "online" }
	| { readonly kind: "stopped"; readonly reason: LinkStopReason };

/**
 * Why a link stopped: the session isn't signed in as the link's member, a
 * newer link for the same linked computer replaced it, the member removed
 * this machine from their linked computers, or the server refused to
 * register it.
 */
export type LinkStopReason = "signedOut" | "replaced" | "removed" | "refused";

export interface LinkOptions {
	/** The saved server's session, whose sign-in registers the machine. */
	readonly session: Session;
	readonly origin: string;
	/** The member the link is for: the machine is registered only while `session` is signed in as them. */
	readonly memberId: string;
	readonly machineKey: () => Promise<string>;
	/** Answers a request the server sends down the link to the app's own MCP server. */
	readonly serve: (request: Request) => Promise<Response>;
	readonly statusChanged: (status: LinkStatus) => void;
}

type Registration =
	| { readonly kind: "registered"; readonly token: string; readonly linkedComputerId: string }
	| { readonly kind: "stopped"; readonly reason: LinkStopReason }
	| { readonly kind: "failed" };

/** One WebSocket of the link, from opening to closing. */
interface OpenLink {
	readonly socket: WebSocket;
	/** The linked computer registration returned, which the server's `ready` must name. */
	readonly linkedComputerId: string;
	ready: boolean;
}

/**
 * Holds this machine's link to one member of one server as their linked
 * computer: registers it with the session, opens the link with the token
 * that returns, answers the requests sent down it once the server says it is
 * ready, and registers and opens it again whenever it closes, until it is
 * stopped or the server says to stop.
 */
export class LinkedComputerLink {
	readonly #options: LinkOptions;
	#status: LinkStatus = { kind: "connecting" };
	#open: OpenLink | undefined;
	#registeredAs: string | undefined;
	#lastHeardAt = 0;
	#pingTimer: NodeJS.Timeout | undefined;
	#handshakeTimer: NodeJS.Timeout | undefined;
	#stableTimer: NodeJS.Timeout | undefined;
	#retryTimer: NodeJS.Timeout | undefined;
	#toolsChangedTimer: NodeJS.Timeout | undefined;
	#retryDelayMs = FIRST_RETRY_DELAY_MS;
	/** Each request being answered, by id, until its answer has finished, even once cancelled. */
	readonly #requests = new Map<string, AbortController>();
	/** The registration under way, which stopping the link aborts. */
	#registering: AbortController | undefined;
	#stopped = false;

	constructor(options: LinkOptions) {
		this.#options = options;
		void this.#connect();
	}

	get status(): LinkStatus {
		return this.#status;
	}

	/** The linked computer the server last registered this machine as, kept while the link is closed; none before it first registers. */
	get linkedComputerId(): string | undefined {
		return this.#registeredAs;
	}

	/**
	 * Tells the server, shortly after, that the gateway offers different tools
	 * now, so it lists them again. A link not ready by then tells it nothing:
	 * the server lists them again whenever a link opens.
	 */
	toolsChanged(): void {
		this.#toolsChangedTimer ??= setTimeout(() => {
			this.#toolsChangedTimer = undefined;
			const open = this.#open;
			if (open?.ready) this.#send(open, { type: "toolsChanged" });
		}, TOOLS_CHANGED_DELAY_MS);
	}

	/** Closes the link for good, abandoning the requests it is answering. */
	stop(): void {
		this.#stopped = true;
		clearTimeout(this.#retryTimer);
		clearTimeout(this.#toolsChangedTimer);
		this.#toolsChangedTimer = undefined;
		this.#registering?.abort();
		this.#registering = undefined;
		const open = this.#open;
		this.#dropSocket();
		open?.socket.close(NORMAL_CLOSURE);
	}

	/** Opens a link the server stopped again, after the usual delay before a retry. */
	restart(): void {
		if (this.#status.kind !== "stopped") return;
		this.#stopped = false;
		this.#retryLater();
	}

	async #connect(): Promise<void> {
		this.#setStatus({ kind: "connecting" });
		const attempt = new AbortController();
		this.#registering = attempt;
		const registration = await this.#register(attempt.signal);
		// Stopped meanwhile; a restart since then has an attempt of its own.
		if (attempt.signal.aborted) return;
		this.#registering = undefined;
		if (registration.kind === "registered") this.#openLink(registration);
		else if (registration.kind === "stopped") this.#stopFor(registration.reason);
		else this.#retryLater();
	}

	/**
	 * Registers the machine, checking that the session is signed in as the
	 * link's member both before and after, so a token registered as anyone
	 * else is never used for them. Gives up once `cancel` aborts.
	 */
	async #register(cancel: AbortSignal): Promise<Registration> {
		const { session, origin } = this.#options;
		const signal = AbortSignal.any([cancel, AbortSignal.timeout(REGISTRATION_TIMEOUT_MS)]);
		const before = await this.#memberCheck(signal);
		if (before) return before;
		const machineKey = await this.#options.machineKey().catch(() => undefined);
		if (!machineKey || signal.aborted) return { kind: "failed" };
		const registration: LinkedComputerRegistration = {
			machineKey,
			name: machineName(),
			platform: process.platform,
		};
		const response = await session
			.fetch(`${origin}${API_BASE_PATH}/linked-computers`, {
				method: "POST",
				// The server refuses a cookie-authenticated write without a trusted Origin, and Electron sends none of its own.
				headers: { "content-type": "application/json", origin },
				body: JSON.stringify(registration),
				credentials: "include",
				// Answered from anywhere else, the registration might not be the member's.
				redirect: "error",
				signal,
			})
			.catch(() => undefined);
		if (response?.status === httpStatus.HTTP_STATUS_UNAUTHORIZED)
			return { kind: "stopped", reason: "signedOut" };
		if (response?.status === httpStatus.HTTP_STATUS_FORBIDDEN)
			return { kind: "stopped", reason: "refused" };
		if (!response?.ok) return { kind: "failed" };
		const body: unknown = await response.json().catch(() => undefined);
		const registered = Option.getOrUndefined(decodeRegistered(body));
		if (!registered) return { kind: "failed" };
		const after = await this.#memberCheck(signal);
		if (after) return after;
		return {
			kind: "registered",
			token: registered.link.token,
			linkedComputerId: registered.linkedComputer.id,
		};
	}

	/** Nothing while the session is signed in as the link's member, or else why registering can't go on. */
	async #memberCheck(signal: AbortSignal): Promise<Registration | undefined> {
		const { session, origin, memberId } = this.#options;
		const signIn = await currentSignIn(session, origin, signal);
		if (signIn === undefined) return { kind: "failed" };
		if (signIn === "signedOut" || signIn.memberId !== memberId) {
			return { kind: "stopped", reason: "signedOut" };
		}
		return undefined;
	}

	#openLink({ token, linkedComputerId }: { token: string; linkedComputerId: string }): void {
		this.#registeredAs = linkedComputerId;
		const socket = new WebSocket(linkUrl(this.#options.origin));
		const open: OpenLink = { socket, linkedComputerId, ready: false };
		this.#open = open;
		this.#lastHeardAt = Date.now();
		this.#pingTimer = setInterval(() => this.#checkAlive(open), LINKED_COMPUTER_PING_INTERVAL_MS);
		this.#handshakeTimer = setTimeout(() => this.#abandon(open), HANDSHAKE_TIMEOUT_MS);
		socket.addEventListener("open", () => this.#send(open, { type: "hello", token }));
		socket.addEventListener("message", (event) => {
			if (open !== this.#open) return;
			this.#lastHeardAt = Date.now();
			if (typeof event.data !== "string") return;
			const frame = decodeFrame(event.data);
			if (Option.isSome(frame)) this.#received(open, frame.value);
		});
		socket.addEventListener("close", (event) => {
			if (open === this.#open) this.#closed(event.code);
		});
	}

	#received(open: OpenLink, frame: ServerToLinkedComputer): void {
		switch (frame.type) {
			case "ready":
				if (open.ready) return;
				if (frame.linkedComputerId !== open.linkedComputerId) {
					this.#abandon(open);
					return;
				}
				open.ready = true;
				clearTimeout(this.#handshakeTimer);
				this.#stableTimer = setTimeout(() => {
					this.#retryDelayMs = FIRST_RETRY_DELAY_MS;
				}, STABLE_LINK_MS);
				this.#setStatus({ kind: "online" });
				return;
			case "ping":
				this.#send(open, { type: "pong" });
				return;
			case "pong":
				return;
			case "request":
				if (open.ready) void this.#answer(open, frame);
				return;
			case "cancel":
				this.#requests.get(frame.id)?.abort();
				return;
		}
	}

	/**
	 * Answers one request with its response head, body chunks and end, or a
	 * failure, unless it is cancelled first. A request whose id is still being
	 * answered is dropped: answering it would end the first one's answer.
	 */
	async #answer(
		open: OpenLink,
		frame: Extract<ServerToLinkedComputer, { type: "request" }>,
	): Promise<void> {
		const { id } = frame;
		if (this.#requests.has(id)) return;
		if (this.#requests.size >= LINKED_COMPUTER_MAX_CONCURRENT_REQUESTS) {
			this.#send(open, {
				type: "failed",
				id,
				reason: "This computer is answering too many requests at once.",
			});
			return;
		}
		const controller = new AbortController();
		this.#requests.set(id, controller);
		const send = (message: LinkedComputerToServer) => {
			if (!controller.signal.aborted) this.#send(open, message);
		};
		try {
			const request = new Request(new URL(frame.path, REQUEST_BASE_URL), {
				method: frame.method,
				headers: frame.headers.map(([name, value]) => [name, value]),
				body: frame.body === null ? null : Buffer.from(frame.body, "base64"),
				signal: controller.signal,
			});
			const response = await this.#options.serve(request);
			send({ type: "response", id, status: response.status, headers: [...response.headers] });
			let sentBytes = 0;
			for await (const chunk of response.body ?? []) {
				if (controller.signal.aborted) return;
				sentBytes += chunk.byteLength;
				if (sentBytes > LINKED_COMPUTER_MAX_RESPONSE_BYTES) {
					send({ type: "failed", id, reason: "The response is too large to send." });
					return;
				}
				for (let start = 0; start < chunk.byteLength; start += MAX_BODY_FRAME_BYTES) {
					await this.#bufferDrained(open, controller.signal);
					const piece = chunk.subarray(start, start + MAX_BODY_FRAME_BYTES);
					send({ type: "body", id, chunk: Buffer.from(piece).toString("base64") });
				}
			}
			send({ type: "end", id });
		} catch (error) {
			send({ type: "failed", id, reason: error instanceof Error ? error.message : String(error) });
		} finally {
			this.#requests.delete(id);
		}
	}

	/** Waits while the socket has more than {@link MAX_BUFFERED_BYTES} still to send. */
	async #bufferDrained(open: OpenLink, signal: AbortSignal): Promise<void> {
		while (
			open === this.#open &&
			!signal.aborted &&
			open.socket.bufferedAmount > MAX_BUFFERED_BYTES
		) {
			await sleep(BUFFER_DRAIN_POLL_MS);
		}
	}

	#checkAlive(open: OpenLink): void {
		if (Date.now() - this.#lastHeardAt > LINK_SILENCE_LIMIT_MS) {
			this.#abandon(open);
			return;
		}
		this.#send(open, { type: "ping" });
	}

	/** Gives up on a socket and tries again. One that died quietly may never finish closing, so it isn't waited on. */
	#abandon(open: OpenLink): void {
		if (open !== this.#open) return;
		this.#closed(undefined);
		open.socket.close();
	}

	#closed(code: number | undefined): void {
		this.#dropSocket();
		if (this.#stopped) return;
		if (code === linkedComputerCloseCodes.signedOut) this.#stopFor("signedOut");
		else if (code === linkedComputerCloseCodes.replaced) this.#stopFor("replaced");
		else if (code === linkedComputerCloseCodes.forgotten) this.#stopFor("removed");
		// Including a refused or expired token, which registering again replaces.
		else this.#retryLater();
	}

	/** Forgets the socket and cancels the requests it brought, which stay reserved until their answers finish. */
	#dropSocket(): void {
		clearInterval(this.#pingTimer);
		clearTimeout(this.#handshakeTimer);
		clearTimeout(this.#stableTimer);
		this.#open = undefined;
		for (const controller of this.#requests.values()) controller.abort();
	}

	#retryLater(): void {
		this.#setStatus({ kind: "connecting" });
		// Stagger reconnects after a server restart, as the SDK does for its event stream.
		const jitteredDelayMs = this.#retryDelayMs * (0.5 + Math.random() / 2);
		this.#retryTimer = setTimeout(() => void this.#connect(), jitteredDelayMs);
		this.#retryDelayMs = Math.min(this.#retryDelayMs * 2, MAX_RETRY_DELAY_MS);
	}

	#stopFor(reason: LinkStopReason): void {
		this.stop();
		this.#setStatus({ kind: "stopped", reason });
	}

	#send(open: OpenLink, message: LinkedComputerToServer): void {
		if (open !== this.#open || open.socket.readyState !== WebSocket.OPEN) return;
		const frame = JSON.stringify(message);
		if (open.socket.bufferedAmount + Buffer.byteLength(frame) > MAX_QUEUED_BYTES) {
			this.#abandon(open);
			return;
		}
		open.socket.send(frame);
	}

	#setStatus(status: LinkStatus): void {
		if (JSON.stringify(status) === JSON.stringify(this.#status)) return;
		this.#status = status;
		this.#options.statusChanged(status);
	}
}

/** The link's WebSocket address on the server at `origin`: `wss:` for HTTPS, `ws:` for HTTP. */
function linkUrl(origin: string): string {
	const url = new URL(`${API_BASE_PATH}${LINKED_COMPUTER_LINK_PATH}`, origin);
	url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
	return url.href;
}

function machineName(): string {
	const name = hostname();
	return isMachineName(name) ? name : FALLBACK_MACHINE_NAME;
}
