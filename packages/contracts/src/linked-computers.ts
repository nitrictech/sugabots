import { Schema } from "effect";
import { uuidSchema } from "./uuid.ts";

/**
 * A linked computer: a member's own machine, which the desktop app links to a
 * Sugabots server so the member's personal bots can use the MCP servers,
 * folders and shell it offers. It is apart from a project's computers, which
 * run at the workspace's computer provider.
 *
 * The app registers the machine whenever it is signed in, and gets back a
 * link token: a short-lived credential that does nothing but open the link,
 * a WebSocket at {@link LINKED_COMPUTER_LINK_PATH}. Over the link the server
 * sends HTTP requests to the app's own MCP server, and the app answers each
 * with a response head, body chunks and an end. The app reaches nothing else
 * on the machine for the server.
 */

/** The link's path, relative to `API_BASE_PATH`. It isn't an `Api` endpoint, because the request becomes a WebSocket. */
export const LINKED_COMPUTER_LINK_PATH = "/linked-computers/link";

/** How long the app has, after the link opens, to send its `hello`. */
export const LINKED_COMPUTER_HELLO_TIMEOUT_MS = 5_000;

/** How often each side sends a `ping` while the link is open, so a link that died quietly is noticed. */
export const LINKED_COMPUTER_PING_INTERVAL_MS = 20_000;

/** How many requests the app works on at once over one link. The server sends no more than this. */
export const LINKED_COMPUTER_MAX_CONCURRENT_REQUESTS = 8;

/** The most response body bytes either side passes on for one request; a longer response fails. */
export const LINKED_COMPUTER_MAX_RESPONSE_BYTES = 16 * 1024 * 1024;

/**
 * How long a request the app has claimed has to finish. After it, the server
 * gives up on the request with an unknown outcome, so the app's own time
 * limits on what it runs for a request must end sooner.
 */
export const LINKED_COMPUTER_REQUEST_DEADLINE_MS = 5 * 60_000;

export const linkedComputerNameSchema = Schema.String.check(
	Schema.isMinLength(1),
	Schema.isMaxLength(100),
);

/** What the app says about the machine when it registers it. */
export const linkedComputerRegistrationSchema = Schema.Struct({
	/**
	 * The app's own id for this machine and account, made once and kept with
	 * the app's settings. Registering again with it updates the same linked
	 * computer rather than making another.
	 */
	machineKey: uuidSchema,
	/** The machine's name, such as its hostname. */
	name: linkedComputerNameSchema,
	/** The operating system, as Node's `process.platform` names it. */
	platform: Schema.String.check(Schema.isMaxLength(32)),
});

export type LinkedComputerRegistration = typeof linkedComputerRegistrationSchema.Type;

/** A linked computer as its owner sees it. */
export const linkedComputerSchema = Schema.Struct({
	id: uuidSchema,
	name: linkedComputerNameSchema,
	platform: Schema.String,
	/** Whether its link is open now. */
	online: Schema.Boolean,
	/** When its link was last heard from; null for one never linked. */
	lastSeenAt: Schema.NullOr(Schema.String),
	createdAt: Schema.String,
});

export type LinkedComputer = typeof linkedComputerSchema.Type;

/** What registering answers: the linked computer, and a token that opens its link once. */
export const linkedComputerRegisteredSchema = Schema.Struct({
	linkedComputer: linkedComputerSchema,
	link: Schema.Struct({
		token: Schema.String,
		expiresAt: Schema.String,
	}),
});

export type LinkedComputerRegistered = typeof linkedComputerRegisteredSchema.Type;

/** A header and its value, in the order sent. */
const headersSchema = Schema.Array(Schema.Tuple([Schema.String, Schema.String]));

/** Bytes, as base64. */
const bytesSchema = Schema.String;

/**
 * What the server sends down a link. `id` pairs a request with what the app
 * sends back about it. `path` is the path of a request to the app's own MCP
 * server, such as `/mcp`; the app sends it nowhere else.
 */
export const serverToLinkedComputerSchema = Schema.Union([
	/** The answer to `hello`: the link is open for this linked computer. */
	Schema.Struct({ type: Schema.Literal("ready"), linkedComputerId: uuidSchema }),
	Schema.Struct({
		type: Schema.Literal("request"),
		id: Schema.String,
		method: Schema.String,
		path: Schema.String,
		headers: headersSchema,
		body: Schema.NullOr(bytesSchema),
	}),
	Schema.Struct({ type: Schema.Literal("cancel"), id: Schema.String }),
	Schema.Struct({ type: Schema.Literal("ping") }),
	Schema.Struct({ type: Schema.Literal("pong") }),
]);

export type ServerToLinkedComputer = typeof serverToLinkedComputerSchema.Type;

/**
 * What the app sends up a link: first its `hello` with the link token, then
 * each request's response as a head, body chunks and an end, or a failure,
 * and `toolsChanged` whenever its MCP server's tools change.
 */
export const linkedComputerToServerSchema = Schema.Union([
	Schema.Struct({ type: Schema.Literal("hello"), token: Schema.String }),
	Schema.Struct({
		type: Schema.Literal("response"),
		id: Schema.String,
		status: Schema.Int,
		headers: headersSchema,
	}),
	Schema.Struct({ type: Schema.Literal("body"), id: Schema.String, chunk: bytesSchema }),
	Schema.Struct({ type: Schema.Literal("end"), id: Schema.String }),
	Schema.Struct({ type: Schema.Literal("failed"), id: Schema.String, reason: Schema.String }),
	/**
	 * The app's MCP server offers a different set of tools than before: a
	 * local MCP server was added or removed, was signed in to or its sign-in
	 * stopped working, or became reachable or unreachable, or a trusted folder
	 * was added or removed. The server lists the tools again before it uses
	 * the listing it keeps.
	 */
	Schema.Struct({ type: Schema.Literal("toolsChanged") }),
	Schema.Struct({ type: Schema.Literal("ping") }),
	Schema.Struct({ type: Schema.Literal("pong") }),
]);

export type LinkedComputerToServer = typeof linkedComputerToServerSchema.Type;

/**
 * WebSocket close codes the server ends a link with, so the app knows
 * whether to register again before reconnecting or to stop.
 */
export const linkedComputerCloseCodes = {
	/** The token was wrong or expired: register again for a fresh one. */
	tokenRefused: 4001,
	/** The session the token came from ended: stop until signed in again. */
	signedOut: 4002,
	/** A newer link for the same linked computer replaced this one. */
	replaced: 4003,
	/** The linked computer was removed by its owner: stop until registered again. */
	forgotten: 4004,
	/** The link reached its maximum age: register again for a fresh token. */
	expired: 4005,
} as const;

/**
 * What the desktop app offers the server's page it shows in its app window,
 * as `window.sugabotsDesktop`. A page in a browser has none.
 */
export interface DesktopAppBridge {
	/**
	 * Opens the app's This computer page at the member it links this
	 * machine for as the linked computer `linkedComputerId`, resolving to
	 * whether it did: false when it links this machine as no such computer,
	 * as when that computer is another machine.
	 */
	openLinkedComputer(linkedComputerId: string): Promise<boolean>;
}
