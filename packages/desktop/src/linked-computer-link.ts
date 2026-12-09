import { hostname } from "node:os";
import { API_BASE_PATH } from "@sugabots/contracts/http";
import {
	LINKED_COMPUTER_LINK_PATH,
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

/** How long the server may stay silent, while the app pings it, before the link counts as dead. */
const LINK_SILENCE_LIMIT_MS = 2 * LINKED_COMPUTER_PING_INTERVAL_MS;

const FIRST_RETRY_DELAY_MS = 1_000;
const MAX_RETRY_DELAY_MS = 30_000;

const HTTP_UNAUTHORIZED = 401;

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
 * Why a link stopped: the session it registered with was signed out, a newer
 * link for the same linked computer replaced it, or the member removed this
 * machine from their linked computers.
 */
export type LinkStopReason = "signedOut" | "replaced" | "removed";

export interface LinkOptions {
	/** The saved server's session, whose sign-in registers the machine. */
	readonly session: Session;
	readonly origin: string;
	readonly machineKey: string;
	/** Answers a request the server sends down the link to the app's own MCP server. */
	readonly serve: (request: Request) => Promise<Response>;
	readonly statusChanged: (status: LinkStatus) => void;
}

/**
 * Holds this machine's link to one saved server as its linked computer:
 * registers it with the account's session, opens the link with the token
 * that returns, answers the requests sent down it, and registers and opens it
 * again whenever it closes, until it is stopped or the server says to stop.
 */
export class LinkedComputerLink {
	readonly #options: LinkOptions;
	#status: LinkStatus = { kind: "connecting" };
	#socket: WebSocket | undefined;
	#lastHeardAt = 0;
	#pingTimer: NodeJS.Timeout | undefined;
	#retryTimer: NodeJS.Timeout | undefined;
	#retryDelayMs = FIRST_RETRY_DELAY_MS;
	readonly #requests = new Map<string, AbortController>();
	#stopped = false;

	constructor(options: LinkOptions) {
		this.#options = options;
		void this.#connect();
	}

	get status(): LinkStatus {
		return this.#status;
	}

	/** Closes the link for good, abandoning the requests it is answering. */
	stop(): void {
		this.#stopped = true;
		clearTimeout(this.#retryTimer);
		const socket = this.#socket;
		this.#dropSocket();
		socket?.close(NORMAL_CLOSURE);
	}

	async #connect(): Promise<void> {
		this.#setStatus({ kind: "connecting" });
		const registered = await this.#register();
		if (this.#stopped) return;
		if (registered === "signedOut") this.#stopFor("signedOut");
		else if (registered) this.#open(registered);
		else this.#retryLater();
	}

	/** A link token, or `signedOut` when the session isn't signed in, or nothing when the server couldn't be asked. */
	async #register(): Promise<string | "signedOut" | undefined> {
		const { session, origin, machineKey } = this.#options;
		const registration: LinkedComputerRegistration = {
			machineKey,
			name: machineName(),
			platform: process.platform,
		};
		const response = await session
			.fetch(`${origin}${API_BASE_PATH}/linked-computers`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(registration),
				credentials: "include",
			})
			.catch(() => undefined);
		if (response?.status === HTTP_UNAUTHORIZED) return "signedOut";
		if (!response?.ok) return undefined;
		const body: unknown = await response.json().catch(() => undefined);
		return Option.getOrUndefined(decodeRegistered(body))?.link.token;
	}

	#open(token: string): void {
		const socket = new WebSocket(linkUrl(this.#options.origin));
		this.#socket = socket;
		this.#lastHeardAt = Date.now();
		this.#pingTimer = setInterval(() => this.#checkAlive(socket), LINKED_COMPUTER_PING_INTERVAL_MS);
		socket.addEventListener("open", () => this.#send(socket, { type: "hello", token }));
		socket.addEventListener("message", (event) => {
			if (socket !== this.#socket) return;
			this.#lastHeardAt = Date.now();
			if (typeof event.data !== "string") return;
			const frame = decodeFrame(event.data);
			if (Option.isSome(frame)) this.#received(socket, frame.value);
		});
		socket.addEventListener("close", (event) => {
			if (socket === this.#socket) this.#closed(event.code);
		});
	}

	#received(socket: WebSocket, frame: ServerToLinkedComputer): void {
		switch (frame.type) {
			case "ready":
				this.#retryDelayMs = FIRST_RETRY_DELAY_MS;
				this.#setStatus({ kind: "online" });
				return;
			case "ping":
				this.#send(socket, { type: "pong" });
				return;
			case "pong":
				return;
			case "request":
				void this.#answer(socket, frame);
				return;
			case "cancel":
				this.#requests.get(frame.id)?.abort();
				this.#requests.delete(frame.id);
				return;
		}
	}

	/** Answers one request with its response head, body chunks and end, or a failure, unless it is cancelled first. */
	async #answer(
		socket: WebSocket,
		frame: Extract<ServerToLinkedComputer, { type: "request" }>,
	): Promise<void> {
		const { id } = frame;
		const controller = new AbortController();
		this.#requests.set(id, controller);
		const send = (message: LinkedComputerToServer) => {
			if (!controller.signal.aborted) this.#send(socket, message);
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
			if (response.body) {
				for await (const chunk of response.body) {
					if (controller.signal.aborted) break;
					send({ type: "body", id, chunk: Buffer.from(chunk).toString("base64") });
				}
			}
			send({ type: "end", id });
		} catch (error) {
			send({ type: "failed", id, reason: error instanceof Error ? error.message : String(error) });
		} finally {
			if (this.#requests.get(id) === controller) this.#requests.delete(id);
		}
	}

	#checkAlive(socket: WebSocket): void {
		if (Date.now() - this.#lastHeardAt > LINK_SILENCE_LIMIT_MS) {
			// A link that died quietly may never finish closing, so it's abandoned rather than waited on.
			this.#closed(undefined);
			socket.close();
			return;
		}
		this.#send(socket, { type: "ping" });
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

	#dropSocket(): void {
		clearInterval(this.#pingTimer);
		this.#socket = undefined;
		for (const controller of this.#requests.values()) controller.abort();
		this.#requests.clear();
	}

	#retryLater(): void {
		this.#setStatus({ kind: "connecting" });
		this.#retryTimer = setTimeout(() => void this.#connect(), this.#retryDelayMs);
		this.#retryDelayMs = Math.min(this.#retryDelayMs * 2, MAX_RETRY_DELAY_MS);
	}

	#stopFor(reason: LinkStopReason): void {
		this.stop();
		this.#setStatus({ kind: "stopped", reason });
	}

	#send(socket: WebSocket, message: LinkedComputerToServer): void {
		if (socket === this.#socket && socket.readyState === WebSocket.OPEN) {
			socket.send(JSON.stringify(message));
		}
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
