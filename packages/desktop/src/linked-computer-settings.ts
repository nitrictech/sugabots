import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Option, Schema } from "effect";
import { app, safeStorage } from "electron";
import { McpSignIn } from "./mcp-sign-in.ts";
import { TrustedFolder } from "./trusted-folders.ts";

/**
 * Names one member of one server, as whom this machine is a linked computer:
 * the server's origin and the member's id, which, unlike their email or the
 * saved server they're signed in through, never changes.
 */
export const MemberKey = Schema.String.pipe(Schema.brand("MemberKey"));
export type MemberKey = typeof MemberKey.Type;

export function memberKey(origin: string, memberId: string): MemberKey {
	return MemberKey.make(`${origin} ${memberId}`);
}

/** A local MCP server the member added, with its sign-in opened. */
export interface LocalMcpServerRecord {
	/** Unique among one member's local MCP servers; the gateway names their tools with it. */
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

const StoredMember = Schema.Struct({
	/** The app's own id for this machine as this member's linked computer, so registering again updates the same one. */
	machineKey: Schema.String,
	/** The member removed this machine from their linked computers, so the app doesn't link it until they ask. */
	linkRemoved: Schema.optional(Schema.Boolean),
	mcpServers: Schema.Array(StoredLocalMcpServer),
	/** The folders the member trusts the app's own tools to work in. */
	trustedFolders: Schema.optional(Schema.Array(TrustedFolder)),
});
type StoredMember = typeof StoredMember.Type;

const StoredFile = Schema.Record(Schema.String, StoredMember);
type StoredFile = typeof StoredFile.Type;

const decodeStoredFile = Schema.decodeUnknownOption(Schema.fromJsonString(StoredFile));
const decodeSignIn = Schema.decodeUnknownOption(Schema.fromJsonString(McpSignIn));

/**
 * What the app keeps about this machine as each member's linked computer, in
 * its settings folder rather than on any Sugabots server: its machine key,
 * whether the member removed it, the local MCP servers they added, with
 * their sign-ins encrypted, and the folders they trust the app's tools with.
 */
export class LinkedComputerSettings {
	#stored: StoredFile;
	#writing: Promise<void> = Promise.resolve();

	private constructor(stored: StoredFile) {
		this.#stored = stored;
	}

	/** The settings as saved, or none when there are none or the file is unreadable. */
	static async load(): Promise<LinkedComputerSettings> {
		const text = await readFile(filePath(), "utf8").catch(() => undefined);
		return new LinkedComputerSettings(Option.getOrElse(decodeStoredFile(text), () => ({})));
	}

	/** The member's machine key, made and saved the first time it's asked for. */
	machineKey(key: MemberKey): string {
		return this.#member(key).machineKey;
	}

	linkRemoved(key: MemberKey): boolean {
		return this.#stored[key]?.linkRemoved === true;
	}

	setLinkRemoved(key: MemberKey, removed: boolean): Promise<void> {
		this.#stored = { ...this.#stored, [key]: { ...this.#member(key), linkRemoved: removed } };
		return this.#write();
	}

	async mcpServers(key: MemberKey): Promise<LocalMcpServerRecord[]> {
		return Promise.all(
			(this.#stored[key]?.mcpServers ?? []).map(async ({ handle, url, signIn }) => ({
				handle,
				url,
				signIn: signIn === undefined ? undefined : await openSignIn(signIn),
			})),
		);
	}

	/** Replaces the member's local MCP servers, saving them in the order saves were asked for. */
	saveMcpServers(key: MemberKey, records: readonly LocalMcpServerRecord[]): Promise<void> {
		return this.#queue(async () => {
			const mcpServers = await Promise.all(records.map(sealRecord));
			this.#stored = { ...this.#stored, [key]: { ...this.#member(key), mcpServers } };
			await writeFile(filePath(), JSON.stringify(this.#stored));
		});
	}

	trustedFolders(key: MemberKey): readonly TrustedFolder[] {
		return this.#stored[key]?.trustedFolders ?? [];
	}

	setTrustedFolders(key: MemberKey, trustedFolders: readonly TrustedFolder[]): Promise<void> {
		this.#stored = { ...this.#stored, [key]: { ...this.#member(key), trustedFolders } };
		return this.#write();
	}

	/** Deletes everything kept for the member, so signing in as them again links this machine afresh. */
	forget(key: MemberKey): Promise<void> {
		// Queued with the saves, so a save asked for before it can't bring the member back after it.
		return this.#queue(async () => {
			const { [key]: _forgotten, ...rest } = this.#stored;
			this.#stored = rest;
			await writeFile(filePath(), JSON.stringify(this.#stored));
		});
	}

	#member(key: MemberKey): StoredMember {
		const existing = this.#stored[key];
		if (existing) return existing;
		const created: StoredMember = { machineKey: randomUUID(), mcpServers: [] };
		this.#stored = { ...this.#stored, [key]: created };
		// Saved at once, since a key made again on the next launch would register another linked computer.
		void this.#write();
		return created;
	}

	#write(): Promise<void> {
		return this.#queue(() => writeFile(filePath(), JSON.stringify(this.#stored)));
	}

	/** Runs `write` after every write asked for before it, whether or not they succeeded. */
	#queue(write: () => Promise<void>): Promise<void> {
		const written = this.#writing.then(write);
		this.#writing = written.catch(() => {});
		return written;
	}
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
	return join(app.getPath("userData"), "linked-computers.json");
}
