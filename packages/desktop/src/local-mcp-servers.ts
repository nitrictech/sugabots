import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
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
import { Option, Schema } from "effect";
import { app, safeStorage } from "electron";
import { McpSignIn, signInWithBrowser, storedSignInProvider } from "./mcp-sign-in.ts";
import type { ServerId } from "./saved-servers.ts";

/** How long a local MCP server has to answer the app's own requests: starting a session and listing its tools. */
const LOCAL_REQUEST_TIMEOUT_MS = 10_000;

const HANDLE_MAX_LENGTH = 32;

const HTTP_UNAUTHORIZED = 401;
const HTTP_FORBIDDEN = 403;
const HTTP_NOT_FOUND = 404;

const LOOPBACK_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);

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

/** A local MCP server the member added, with its sign-in opened. */
interface LocalMcpServerRecord {
	/** Unique among one saved server's local MCP servers; the gateway names their tools with it. */
	readonly handle: string;
	readonly url: string;
	readonly signIn: McpSignIn | undefined;
}

const StoredLocalMcpServer = Schema.Struct({
	handle: Schema.String,
	url: Schema.String,
	/** The sign-in as JSON, encrypted with Electron's `safeStorage`, in base64. */
	signIn: Schema.optional(Schema.String),
});
type StoredLocalMcpServer = typeof StoredLocalMcpServer.Type;

const StoredFile = Schema.Record(Schema.String, Schema.Array(StoredLocalMcpServer));
type StoredFile = typeof StoredFile.Type;

const decodeStoredFile = Schema.decodeUnknownOption(Schema.fromJsonString(StoredFile));
const decodeSignIn = Schema.decodeUnknownOption(Schema.fromJsonString(McpSignIn));

/**
 * The local MCP servers of every saved server, kept in the app's settings
 * folder rather than on any Sugabots server, with their sign-ins encrypted.
 */
export class LocalMcpServerFile {
	#stored: StoredFile;
	#writing: Promise<void> = Promise.resolve();

	private constructor(stored: StoredFile) {
		this.#stored = stored;
	}

	/** The file as saved, or empty when there is none or it is unreadable. */
	static async load(): Promise<LocalMcpServerFile> {
		const text = await readFile(filePath(), "utf8").catch(() => undefined);
		return new LocalMcpServerFile(Option.getOrElse(decodeStoredFile(text), () => ({})));
	}

	async records(id: ServerId): Promise<LocalMcpServerRecord[]> {
		return Promise.all(
			(this.#stored[id] ?? []).map(async ({ handle, url, signIn }) => ({
				handle,
				url,
				signIn: signIn === undefined ? undefined : await openSignIn(signIn),
			})),
		);
	}

	/** Replaces the local MCP servers of `id`, writing saves in the order they were asked for. */
	save(id: ServerId, records: readonly LocalMcpServerRecord[]): Promise<void> {
		this.#writing = this.#writing.then(async () => {
			const sealed = await Promise.all(records.map(sealRecord));
			this.#stored = { ...this.#stored, [id]: sealed };
			await writeFile(filePath(), JSON.stringify(this.#stored));
		});
		return this.#writing;
	}

	forget(id: ServerId): Promise<void> {
		this.#writing = this.#writing.then(async () => {
			const { [id]: _forgotten, ...rest } = this.#stored;
			this.#stored = rest;
			await writeFile(filePath(), JSON.stringify(this.#stored));
		});
		return this.#writing;
	}
}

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
 * The local MCP servers the member added for one saved server's account:
 * a client of each, the tools each offers now, and signing in to them.
 */
export class LocalMcpServers {
	readonly #id: ServerId;
	readonly #file: LocalMcpServerFile;
	readonly #changed: () => void;
	#entries: Entry[];

	private constructor(
		id: ServerId,
		file: LocalMcpServerFile,
		records: readonly LocalMcpServerRecord[],
		changed: () => void,
	) {
		this.#id = id;
		this.#file = file;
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

	/** The local MCP servers saved for `id`; `changed` is called whenever one's status or tools change. */
	static async load(
		id: ServerId,
		file: LocalMcpServerFile,
		changed: () => void,
	): Promise<LocalMcpServers> {
		return new LocalMcpServers(id, file, await file.records(id), changed);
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
		const url = parseLoopbackUrl(address);
		if (!url) {
			return {
				ok: false,
				message:
					"Enter the address of an MCP server on this computer, such as http://localhost:3773/mcp.",
			};
		}
		if (this.#entries.some((entry) => entry.url.href === url.href)) {
			return { ok: false, message: "That MCP server is already added." };
		}
		const name = (await serverName(url)) ?? url.host;
		const entry: Entry = {
			handle: uniqueHandle(name, new Set(this.#entries.map(({ handle }) => handle))),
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
		const entry = this.#entry(handle);
		if (!entry) return Promise.resolve({ ok: false, message: "That MCP server was removed." });
		entry.signingIn ??= this.#signIn(entry).finally(() => {
			entry.signingIn = undefined;
		});
		return entry.signingIn;
	}

	/** Asks every local MCP server for its tools again, updating each one's status. */
	async refresh(): Promise<void> {
		await Promise.all(this.#entries.map((entry) => this.#refresh(entry)));
	}

	/** The tools of each local MCP server that answers now; one that can't be reached or needs sign-in offers none. */
	async availableTools(): Promise<LocalMcpServerTools[]> {
		await this.refresh();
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
		try {
			return await this.#withClient(
				entry,
				(client) => client.callTool({ name: toolName, arguments: args }, undefined, { signal }),
				signal,
			);
		} catch (error) {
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

	close(): void {
		for (const entry of this.#entries) this.#dropClient(entry);
	}

	#entry(handle: string): Entry | undefined {
		return this.#entries.find((entry) => entry.handle === handle);
	}

	async #signIn(entry: Entry): Promise<LocalMcpServerResult> {
		let signIn: McpSignIn;
		try {
			signIn = await signInWithBrowser(entry.url);
		} catch (error) {
			const reason = error instanceof Error ? error.message : String(error);
			return { ok: false, message: `Couldn't sign in to ${entry.handle}: ${reason}` };
		}
		entry.signIn = signIn;
		this.#dropClient(entry);
		await this.#save();
		await this.#refresh(entry);
		return { ok: true };
	}

	async #refresh(entry: Entry): Promise<void> {
		try {
			const tools = await this.#withClient(entry, listAllTools);
			this.#setStatus(entry, "ready", tools);
		} catch (error) {
			this.#setStatus(entry, statusAfter(error), []);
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
	 * Runs `use` with the entry's client, starting one when it has none. A
	 * client whose server can't be reached is dropped, so the next use starts
	 * another. One whose session the server doesn't know, as after the server
	 * restarted, is replaced and `use` run again: the server answered without
	 * running the request.
	 */
	async #withClient<T>(
		entry: Entry,
		use: (client: Client) => Promise<T>,
		signal?: AbortSignal,
	): Promise<T> {
		const client = this.#client(entry);
		try {
			return await use(await client);
		} catch (error) {
			if (signal?.aborted || error instanceof McpError) throw error;
			this.#dropClient(entry, client);
			if (!(error instanceof StreamableHTTPError && error.code === HTTP_NOT_FOUND)) throw error;
			return use(await this.#client(entry));
		}
	}

	#client(entry: Entry): Promise<Client> {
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
		const client = new Client({ name: "Sugabots", version: app.getVersion() });
		await client.connect(new StreamableHTTPClientTransport(entry.url, { authProvider }), {
			timeout: LOCAL_REQUEST_TIMEOUT_MS,
		});
		return client;
	}

	#dropClient(entry: Entry, client = entry.client): void {
		if (!client || entry.client !== client) return;
		entry.client = undefined;
		void client.then((started) => started.close()).catch(() => {});
	}

	#save(): Promise<void> {
		const records = this.#entries.map(({ handle, url, signIn }) => ({
			handle,
			url: url.href,
			signIn,
		}));
		return this.#file.save(this.#id, records);
	}
}

/** `address` as a URL, when it is an HTTP or HTTPS address on this machine. */
function parseLoopbackUrl(address: string): URL | undefined {
	const url = URL.parse(address.trim());
	if (!url || (url.protocol !== "http:" && url.protocol !== "https:")) return undefined;
	return LOOPBACK_HOSTNAMES.has(url.hostname) ? url : undefined;
}

/** What the server at `url` calls itself: its own name, or, when it wants a sign-in first, its sign-in metadata's. */
async function serverName(url: URL): Promise<string | undefined> {
	const client = new Client({ name: "Sugabots", version: app.getVersion() });
	try {
		await client.connect(new StreamableHTTPClientTransport(url), {
			timeout: LOCAL_REQUEST_TIMEOUT_MS,
		});
		const server = client.getServerVersion();
		return server?.title ?? server?.name;
	} catch {
		const metadata = await discoverOAuthProtectedResourceMetadata(url).catch(() => undefined);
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

async function listAllTools(client: Client): Promise<Tool[]> {
	const tools: Tool[] = [];
	let cursor: string | undefined;
	do {
		const page = await client.listTools(cursor === undefined ? undefined : { cursor }, {
			timeout: LOCAL_REQUEST_TIMEOUT_MS,
		});
		tools.push(...page.tools);
		cursor = page.nextCursor;
	} while (cursor !== undefined);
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

async function sealRecord(record: LocalMcpServerRecord): Promise<StoredLocalMcpServer> {
	const { handle, url, signIn } = record;
	// Without an OS keychain, the sign-in lasts until the app quits rather than being kept unencrypted.
	if (!signIn || !(await safeStorage.isAsyncEncryptionAvailable())) return { handle, url };
	const sealed = await safeStorage.encryptStringAsync(JSON.stringify(signIn));
	return { handle, url, signIn: sealed.toString("base64") };
}

async function openSignIn(sealed: string): Promise<McpSignIn | undefined> {
	try {
		const { result } = await safeStorage.decryptStringAsync(Buffer.from(sealed, "base64"));
		return Option.getOrUndefined(decodeSignIn(result));
	} catch {
		return undefined;
	}
}

function filePath(): string {
	return join(app.getPath("userData"), "local-mcp-servers.json");
}
