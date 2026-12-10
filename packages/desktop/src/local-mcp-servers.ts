import {
	discoverOAuthProtectedResourceMetadata,
	UnauthorizedError,
} from "@modelcontextprotocol/sdk/client/auth.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
	StreamableHTTPClientTransport,
	StreamableHTTPError,
} from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { McpError, type Tool } from "@modelcontextprotocol/sdk/types.js";
import { LINKED_COMPUTER_REQUEST_DEADLINE_MS } from "@sugabots/contracts/linked-computers";
import { app } from "electron";
import { FOLDER_TOOLS_HANDLE } from "./folder-tools.ts";
import type {
	LinkedComputerSettings,
	LocalMcpServerRecord,
	MemberKey,
} from "./linked-computer-settings.ts";
import { isLoopbackUrl, loopbackFetch } from "./loopback.ts";
import { type McpSignIn, signInWithBrowser, storedSignInProvider } from "./mcp-sign-in.ts";

/** How long a local MCP server has to answer one of the app's own requests, such as starting a session. */
const LOCAL_REQUEST_TIMEOUT_MS = 10_000;

/** How long a local MCP server has to list all its tools, however many pages they take. */
const TOOL_LIST_DEADLINE_MS = 30_000;

/** The most pages of tools read from one server; the tools on any later page are left out. */
const MAX_TOOL_PAGES = 20;

/** How long a forwarded tool call may run, leaving time to connect and return its result. */
const TOOL_CALL_TIMEOUT_MS = LINKED_COMPUTER_REQUEST_DEADLINE_MS * 0.8;

const HANDLE_MAX_LENGTH = 32;

const HTTP_UNAUTHORIZED = 401;
const HTTP_FORBIDDEN = 403;
const HTTP_NOT_FOUND = 404;

const CLOSED_MESSAGE = "This account was removed from the app.";
const CLOSED: LocalMcpServerResult = { ok: false, message: CLOSED_MESSAGE };

/** Whether the app can use a local MCP server's tools now. */
export type LocalMcpServerStatus = "checking" | "ready" | "needsSignIn" | "unreachable";

/** A local MCP server as the This computer window shows it. */
export interface LocalMcpServerSummary {
	readonly handle: string;
	readonly url: string;
	readonly status: LocalMcpServerStatus;
	readonly signedIn: boolean;
	readonly toolCount: number;
}

/** The tools one local MCP server offers now. */
export interface LocalMcpServerTools {
	readonly handle: string;
	readonly tools: readonly Tool[];
}

export type LocalMcpServerResult =
	| { readonly ok: true }
	| { readonly ok: false; readonly message: string };

interface Entry {
	readonly handle: string;
	readonly url: URL;
	signIn: McpSignIn | undefined;
	status: LocalMcpServerStatus;
	tools: readonly Tool[];
	client: Promise<Client> | undefined;
	signingIn: Promise<LocalMcpServerResult> | undefined;
}

/**
 * The local MCP servers one member added: a client of each, the tools each
 * offers now, and signing in to them. Once closed, as when the member's
 * account is removed from the app, it saves nothing and starts no client,
 * and any add or sign-in under way is cancelled.
 */
export class LocalMcpServers {
	readonly #key: MemberKey;
	readonly #settings: LinkedComputerSettings;
	readonly #changed: () => void;
	readonly #closing = new AbortController();
	#entries: Entry[];

	private constructor(
		key: MemberKey,
		settings: LinkedComputerSettings,
		records: readonly LocalMcpServerRecord[],
		changed: () => void,
	) {
		this.#key = key;
		this.#settings = settings;
		this.#changed = changed;
		this.#entries = records.map((record) => ({
			handle: record.handle,
			url: new URL(record.url),
			signIn: record.signIn,
			status: "checking",
			tools: [],
			client: undefined,
			signingIn: undefined,
		}));
	}

	/** The member's saved local MCP servers; `changed` is called whenever one's status or tools change. */
	static async load(
		key: MemberKey,
		settings: LinkedComputerSettings,
		changed: () => void,
	): Promise<LocalMcpServers> {
		return new LocalMcpServers(key, settings, await settings.mcpServers(key), changed);
	}

	list(): LocalMcpServerSummary[] {
		return this.#entries.map((entry) => ({
			handle: entry.handle,
			url: entry.url.href,
			status: entry.status,
			signedIn: entry.signIn !== undefined,
			toolCount: entry.tools.length,
		}));
	}

	/** Adds the MCP server at `address`, which must be on this machine, named by what it calls itself. */
	async add(address: string): Promise<LocalMcpServerResult> {
		if (this.#closed) return CLOSED;
		const url = parseLoopbackUrl(address);
		if (!url) {
			return {
				ok: false,
				message:
					"Enter the address of an MCP server on this computer, such as http://localhost:3773/mcp.",
			};
		}
		if (this.#added(url)) return { ok: false, message: "That MCP server is already added." };
		const name = (await serverName(url, this.#closing.signal)) ?? url.host;
		if (this.#closed) return CLOSED;
		// Checked again, since another add of the same address may have finished meanwhile.
		if (this.#added(url)) return { ok: false, message: "That MCP server is already added." };
		const entry: Entry = {
			handle: uniqueHandle(
				name,
				new Set([FOLDER_TOOLS_HANDLE, ...this.#entries.map(({ handle }) => handle)]),
			),
			url,
			signIn: undefined,
			status: "checking",
			tools: [],
			client: undefined,
			signingIn: undefined,
		};
		this.#entries = [...this.#entries, entry];
		this.#changed();
		await this.#save();
		void this.#refresh(entry);
		return { ok: true };
	}

	async remove(handle: string): Promise<void> {
		const entry = this.#entry(handle);
		if (!entry) return;
		this.#entries = this.#entries.filter((other) => other !== entry);
		this.#dropClient(entry);
		this.#changed();
		await this.#save();
	}

	/** Signs in to `handle` in the member's browser; a sign-in already under way is waited for rather than started again. */
	signIn(handle: string): Promise<LocalMcpServerResult> {
		if (this.#closed) return Promise.resolve(CLOSED);
		const entry = this.#entry(handle);
		if (!entry) return Promise.resolve({ ok: false, message: "That MCP server was removed." });
		entry.signingIn ??= this.#signIn(entry).finally(() => {
			entry.signingIn = undefined;
		});
		return entry.signingIn;
	}

	/** Asks every local MCP server for its tools again, updating each one's status, until `signal` aborts. */
	async refresh(signal?: AbortSignal): Promise<void> {
		await Promise.all(this.#entries.map((entry) => this.#refresh(entry, signal)));
	}

	/** The tools of each local MCP server that answers now; one that can't be reached or needs sign-in offers none. */
	async availableTools(signal: AbortSignal): Promise<LocalMcpServerTools[]> {
		await this.refresh(signal);
		signal.throwIfAborted();
		return this.#entries
			.filter((entry) => entry.status === "ready")
			.map(({ handle, tools }) => ({ handle, tools }));
	}

	/**
	 * Calls `toolName` on the local MCP server `handle`. A server that needs
	 * sign-in or can't be reached answers with a tool error saying so; an error
	 * the server itself answers with is passed on.
	 */
	async callTool(
		handle: string,
		toolName: string,
		args: Record<string, unknown> | undefined,
		signal: AbortSignal,
	): Promise<Awaited<ReturnType<Client["callTool"]>>> {
		const entry = this.#entry(handle);
		if (!entry) return toolError(`There's no MCP server ${handle} on this computer now.`);
		const deadline = AbortSignal.timeout(TOOL_CALL_TIMEOUT_MS);
		const calling = AbortSignal.any([signal, deadline]);
		try {
			return await this.#withClient(
				entry,
				(client) =>
					client.callTool({ name: toolName, arguments: args }, undefined, {
						signal: calling,
						timeout: TOOL_CALL_TIMEOUT_MS,
					}),
				calling,
			);
		} catch (error) {
			if (deadline.aborted && !signal.aborted) {
				return toolError(`${handle} on this computer took too long to answer.`);
			}
			if (error instanceof McpError || signal.aborted) throw error;
			const status = statusAfter(error);
			this.#setStatus(entry, status, []);
			return toolError(
				status === "needsSignIn"
					? `Sign in to ${handle} again in the Sugabots app, in its This computer window.`
					: `${handle} on this computer couldn't be reached.`,
			);
		}
	}

	/** Stops for good: cancels adds and sign-ins under way, closes every client, and refuses to save. */
	close(): void {
		this.#closing.abort();
		for (const entry of this.#entries) this.#dropClient(entry);
	}

	get #closed(): boolean {
		return this.#closing.signal.aborted;
	}

	#entry(handle: string): Entry | undefined {
		return this.#entries.find((entry) => entry.handle === handle);
	}

	#added(url: URL): boolean {
		return this.#entries.some((entry) => entry.url.href === url.href);
	}

	async #signIn(entry: Entry): Promise<LocalMcpServerResult> {
		let signIn: McpSignIn;
		try {
			signIn = await signInWithBrowser(entry.url, this.#closing.signal);
		} catch (error) {
			if (this.#closed) return CLOSED;
			const reason = error instanceof Error ? error.message : String(error);
			return { ok: false, message: `Couldn't sign in to ${entry.handle}: ${reason}` };
		}
		if (this.#closed) return CLOSED;
		if (!this.#entries.includes(entry))
			return { ok: false, message: "That MCP server was removed." };
		entry.signIn = signIn;
		this.#dropClient(entry);
		await this.#save();
		await this.#refresh(entry);
		return { ok: true };
	}

	/** Lists the entry's tools and records whether it answered; one `signal` aborted records nothing. */
	async #refresh(entry: Entry, signal?: AbortSignal): Promise<void> {
		const deadline = AbortSignal.timeout(TOOL_LIST_DEADLINE_MS);
		const listing = signal ? AbortSignal.any([signal, deadline]) : deadline;
		try {
			const tools = await this.#withClient(entry, (client) => listTools(client, listing), listing);
			this.#setStatus(entry, "ready", tools);
		} catch (error) {
			if (signal?.aborted) return;
			this.#setStatus(entry, deadline.aborted ? "unreachable" : statusAfter(error), []);
		}
	}

	#setStatus(entry: Entry, status: LocalMcpServerStatus, tools: readonly Tool[]): void {
		const changed =
			entry.status !== status || JSON.stringify(entry.tools) !== JSON.stringify(tools);
		entry.status = status;
		entry.tools = tools;
		if (changed) this.#changed();
	}

	/**
	 * Runs `use` with the entry's client, starting one when it has none, until
	 * `signal` aborts. A client whose server can't be reached is dropped, so the
	 * next use starts another. One whose session the server doesn't know, as
	 * after the server restarted, is replaced and `use` run again: the server
	 * answered without running the request.
	 */
	async #withClient<T>(
		entry: Entry,
		use: (client: Client) => Promise<T>,
		signal: AbortSignal,
	): Promise<T> {
		const client = this.#client(entry);
		try {
			return await use(await untilAborted(client, signal));
		} catch (error) {
			if (signal.aborted || error instanceof McpError) throw error;
			this.#dropClient(entry, client);
			if (!(error instanceof StreamableHTTPError && error.code === HTTP_NOT_FOUND)) throw error;
			return use(await untilAborted(this.#client(entry), signal));
		}
	}

	#client(entry: Entry): Promise<Client> {
		if (this.#closed) return Promise.reject(new Error(CLOSED_MESSAGE));
		if (entry.client) return entry.client;
		const started = this.#startClient(entry);
		entry.client = started;
		started.catch(() => this.#dropClient(entry, started));
		return started;
	}

	async #startClient(entry: Entry): Promise<Client> {
		// Without a sign-in, no provider, so a server that wants one isn't registered with as a client until the member signs in.
		const authProvider =
			entry.signIn &&
			storedSignInProvider(entry.signIn, (signIn) => {
				entry.signIn = signIn;
				void this.#save();
			});
		const transport = new StreamableHTTPClientTransport(entry.url, {
			authProvider,
			fetch: loopbackFetch(this.#closing.signal),
		});
		const client = new Client({ name: "Sugabots", version: app.getVersion() });
		await client.connect(transport, { timeout: LOCAL_REQUEST_TIMEOUT_MS });
		return client;
	}

	#dropClient(entry: Entry, client = entry.client): void {
		if (!client || entry.client !== client) return;
		entry.client = undefined;
		void client.then((started) => started.close()).catch(() => {});
	}

	#save(): Promise<void> {
		if (this.#closed) return Promise.resolve();
		const records = this.#entries.map(({ handle, url, signIn }) => ({
			handle,
			url: url.href,
			signIn,
		}));
		return this.#settings.saveMcpServers(this.#key, records);
	}
}

/** `address` as a URL, when it is an HTTP or HTTPS address on this machine. */
function parseLoopbackUrl(address: string): URL | undefined {
	const url = URL.parse(address.trim());
	return url && isLoopbackUrl(url) ? url : undefined;
}

/** What the server at `url` calls itself: its own name, or, when it wants a sign-in first, its sign-in metadata's. */
async function serverName(url: URL, signal: AbortSignal): Promise<string | undefined> {
	const fetch = loopbackFetch(signal);
	const client = new Client({ name: "Sugabots", version: app.getVersion() });
	try {
		await client.connect(new StreamableHTTPClientTransport(url, { fetch }), {
			timeout: LOCAL_REQUEST_TIMEOUT_MS,
			signal,
		});
		const server = client.getServerVersion();
		return server?.title ?? server?.name;
	} catch {
		const metadata = await discoverOAuthProtectedResourceMetadata(url, undefined, fetch).catch(
			() => undefined,
		);
		return metadata?.resource_name;
	} finally {
		await client.close().catch(() => {});
	}
}

/** `name` in lower-case words joined by hyphens, numbered when another local MCP server has it already. */
function uniqueHandle(name: string, taken: ReadonlySet<string>): string {
	const words = name
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, HANDLE_MAX_LENGTH)
		.replace(/-+$/, "");
	const base = words || "mcp";
	if (!taken.has(base)) return base;
	for (let number = 2; ; number++) {
		const numbered = `${base}-${number}`;
		if (!taken.has(numbered)) return numbered;
	}
}

/** The server's tools, from at most {@link MAX_TOOL_PAGES} pages. */
async function listTools(client: Client, signal: AbortSignal): Promise<Tool[]> {
	const tools: Tool[] = [];
	let cursor: string | undefined;
	for (let page = 0; page < MAX_TOOL_PAGES; page++) {
		const listed = await client.listTools(cursor === undefined ? undefined : { cursor }, {
			signal,
			timeout: LOCAL_REQUEST_TIMEOUT_MS,
		});
		tools.push(...listed.tools);
		cursor = listed.nextCursor;
		if (cursor === undefined) break;
	}
	return tools;
}

/** Whether a request that failed with `error` means the server needs signing in to, or couldn't be reached. */
function statusAfter(error: unknown): LocalMcpServerStatus {
	if (error instanceof UnauthorizedError) return "needsSignIn";
	if (
		error instanceof StreamableHTTPError &&
		(error.code === HTTP_UNAUTHORIZED || error.code === HTTP_FORBIDDEN)
	) {
		return "needsSignIn";
	}
	return "unreachable";
}

function toolError(text: string) {
	return { content: [{ type: "text" as const, text }], isError: true };
}

/** `promise`, or `signal`'s reason once it aborts first; what `promise` waits on carries on either way. */
function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
	if (signal.aborted) return Promise.reject(signal.reason);
	return new Promise((resolve, reject) => {
		const abandon = () => reject(signal.reason);
		signal.addEventListener("abort", abandon, { once: true });
		promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abandon));
	});
}
