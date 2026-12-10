import { app } from "electron";
import { savedServerSession } from "./app-window.ts";
import { currentConfinement, describeConfinement } from "./confined-commands.ts";
import { LinkedComputerLink } from "./linked-computer-link.ts";
import { LinkedComputerSettings, type MemberKey, memberKey } from "./linked-computer-settings.ts";
import { LocalMcpServers } from "./local-mcp-servers.ts";
import { serveMcpGateway } from "./mcp-gateway.ts";
import type { DesktopResult } from "./result.ts";
import {
	type SavedServer,
	type SavedServers,
	type ServerId,
	serverById,
	serverLabel,
} from "./saved-servers.ts";
import type {
	LinkState,
	SignedInAccount,
	ThisComputerState,
	TrustedFolderState,
} from "./this-computer/bridge.ts";
import { folderToTrust, verifyTrustedFolders } from "./trusted-folders.ts";

/** What the linked computers leave to the rest of the app. */
export interface LinkedComputersEvents {
	/** Something the This computer page shows changed. */
	changed(): void;
	/** A link stopped because the saved server `id`'s session isn't signed in as its member, which that server's sign-in watch should check. */
	signedOut(id: ServerId): void;
}

/** A member a saved server is signed in as. */
interface SignedInMember {
	readonly key: MemberKey;
	readonly memberId: string;
}

interface HeldLink {
	/** The saved server whose session registered it. */
	readonly serverId: ServerId;
	readonly link: LinkedComputerLink;
}

/**
 * This machine as a linked computer of each member a saved server is signed
 * in as: the link the app holds for them, and the local MCP servers its
 * gateway offers them. Both belong to the member, not to the saved server, so
 * signing a saved server in as someone else never offers them the first
 * member's servers or sign-ins.
 */
export class LinkedComputers {
	readonly #settings: LinkedComputerSettings;
	readonly #events: LinkedComputersEvents;
	readonly #links = new Map<MemberKey, HeldLink>();
	readonly #localServers = new Map<MemberKey, Promise<LocalMcpServers>>();

	private constructor(settings: LinkedComputerSettings, events: LinkedComputersEvents) {
		this.#settings = settings;
		this.#events = events;
	}

	static async load(events: LinkedComputersEvents): Promise<LinkedComputers> {
		return new LinkedComputers(await LinkedComputerSettings.load(), events);
	}

	/**
	 * Holds one link for each member a saved server is signed in as, unless
	 * they removed this machine, and closes the rest. A link the server
	 * stopped stays stopped until {@link signInConfirmed} or {@link linkAgain}.
	 */
	update(saved: SavedServers): void {
		const wanted = new Map<MemberKey, { server: SavedServer; member: SignedInMember }>();
		for (const server of saved.servers) {
			const member = signedInMember(server);
			if (!member || wanted.has(member.key) || this.#settings.linkRemoved(member.key)) continue;
			wanted.set(member.key, { server, member });
		}
		for (const [key, held] of this.#links) {
			if (wanted.get(key)?.server.id === held.serverId) continue;
			held.link.stop();
			this.#links.delete(key);
		}
		for (const key of this.#localServers.keys()) {
			if (!wanted.has(key)) void this.#closeLocalServers(key);
		}
		for (const [key, { server, member }] of wanted) {
			if (this.#links.has(key)) continue;
			this.#links.set(key, { serverId: server.id, link: this.#startLink(server, member) });
		}
		this.#events.changed();
	}

	/** The saved server `id`'s sign-in watch found it signed in, so a link stopped for being signed out is opened again. */
	signInConfirmed(saved: SavedServers, id: ServerId): void {
		const member = signedInMember(serverById(saved, id));
		const held = member && this.#links.get(member.key);
		if (held?.serverId !== id) return;
		const { status } = held.link;
		if (status.kind === "stopped" && status.reason === "signedOut") held.link.restart();
	}

	/** Links this machine for the member again, after they removed it from their linked computers or the server refused it. */
	async linkAgain(currentSaved: () => SavedServers, key: MemberKey): Promise<void> {
		await this.#settings.setLinkRemoved(key, false);
		// Read after the write, since saved servers may have been signed in as others or removed meanwhile.
		const saved = currentSaved();
		this.update(saved);
		if (this.signedInMember(saved, key) !== key) return;
		const link = this.#links.get(key)?.link;
		if (link?.status.kind === "stopped") link.restart();
	}

	/**
	 * Stops linking for `removed`, a saved server just removed from `saved`,
	 * and deletes its member's local MCP servers and sign-ins unless another
	 * saved server is still signed in as them.
	 */
	async forget(saved: SavedServers, removed: SavedServer): Promise<void> {
		const key = signedInMember(removed)?.key;
		const closing =
			key && !saved.servers.some((server) => signedInMember(server)?.key === key)
				? this.#closeLocalServers(key)
				: undefined;
		this.update(saved);
		if (!key || !closing) return;
		await closing;
		await this.#settings.forget(key);
	}

	async #closeLocalServers(key: MemberKey): Promise<void> {
		const servers = this.#localServers.get(key);
		this.#localServers.delete(key);
		try {
			(await servers)?.close();
		} catch (error) {
			console.error("Couldn't close local MCP servers", error);
		}
	}

	/** The member `value` names, when a saved server is signed in as them; `value` comes from a page, so it is checked. */
	signedInMember(saved: SavedServers, value: unknown): MemberKey | undefined {
		return saved.servers.map((server) => signedInMember(server)?.key).find((key) => key === value);
	}

	/** The member whose link the server registered this machine for as the linked computer `linkedComputerId`, if any. */
	memberLinkedAs(linkedComputerId: string): MemberKey | undefined {
		for (const [key, held] of this.#links) {
			if (held.link.linkedComputerId === linkedComputerId) return key;
		}
		return undefined;
	}

	/** Asks every signed-in member's local MCP servers for their tools again. */
	refresh(saved: SavedServers): void {
		const keys = new Set(saved.servers.map((server) => signedInMember(server)?.key));
		for (const key of keys) {
			if (key && !this.#settings.linkRemoved(key)) {
				void this.localServers(key).then((servers) => servers.refresh());
			}
		}
	}

	/** The local MCP servers the member added. */
	localServers(key: MemberKey): Promise<LocalMcpServers> {
		let servers = this.#localServers.get(key);
		if (!servers) {
			servers = LocalMcpServers.load(key, this.#settings, () => this.#toolsChanged(key));
			this.#localServers.set(key, servers);
		}
		return servers;
	}

	/** What the This computer page shows: every signed-in saved server, its member's link and local MCP servers. */
	async state(saved: SavedServers): Promise<ThisComputerState> {
		const accounts = saved.servers.flatMap((server) => {
			const member = signedInMember(server);
			return member ? [this.#account(saved, server, member.key)] : [];
		});
		return {
			accounts: await Promise.all(accounts),
			commands: describeConfinement(currentConfinement()).member,
		};
	}

	/**
	 * Trusts `folder` for the member's tools, as the folder at its real path now.
	 * Trusting a folder at a path already trusted trusts whatever is there now,
	 * as the member must after it was moved or replaced.
	 */
	async addTrustedFolder(key: MemberKey, folder: string): Promise<DesktopResult> {
		const trusting = await folderToTrust(folder);
		if (!trusting.ok) return trusting;
		const others = this.#settings
			.trustedFolders(key)
			.filter((each) => each.path !== trusting.folder.path);
		await this.#settings.setTrustedFolders(key, [...others, trusting.folder]);
		this.#toolsChanged(key);
		return { ok: true };
	}

	async removeTrustedFolder(key: MemberKey, path: string): Promise<void> {
		const trusted = this.#settings.trustedFolders(key);
		if (!trusted.some((folder) => folder.path === path)) return;
		await this.#settings.setTrustedFolders(
			key,
			trusted.filter((folder) => folder.path !== path),
		);
		this.#toolsChanged(key);
	}

	/** The member's local MCP servers or trusted folders changed, so their gateway may offer different tools. */
	#toolsChanged(key: MemberKey): void {
		this.#links.get(key)?.link.toolsChanged();
		this.#events.changed();
	}

	async #account(
		saved: SavedServers,
		server: SavedServer,
		key: MemberKey,
	): Promise<SignedInAccount> {
		return {
			serverId: server.id,
			memberKey: key,
			label: serverLabel(saved, server),
			link: this.#linkStatus(key),
			mcpServers: this.#settings.linkRemoved(key) ? [] : (await this.localServers(key)).list(),
			trustedFolders: await this.#trustedFolderStates(key),
		};
	}

	async #trustedFolderStates(key: MemberKey): Promise<TrustedFolderState[]> {
		const trusted = this.#settings.trustedFolders(key);
		const { changed } = await verifyTrustedFolders(trusted);
		return trusted.map(({ path }) => ({ path, changed: changed.includes(path) }));
	}

	#linkStatus(key: MemberKey): LinkState {
		if (this.#settings.linkRemoved(key)) return "removed";
		const status = this.#links.get(key)?.link.status;
		if (!status) return "connecting";
		return status.kind === "stopped" ? status.reason : status.kind;
	}

	#startLink(server: SavedServer, member: SignedInMember): LinkedComputerLink {
		return new LinkedComputerLink({
			session: savedServerSession(server.id),
			origin: server.origin,
			memberId: member.memberId,
			machineKey: () => this.#settings.machineKey(member.key),
			serve: async (request) =>
				serveMcpGateway(
					await this.localServers(member.key),
					this.#settings.trustedFolders(member.key),
					request,
					app.getVersion(),
				),
			statusChanged: (status) => {
				if (status.kind === "stopped" && status.reason === "removed") {
					void this.#settings.setLinkRemoved(member.key, true);
					void this.#closeLocalServers(member.key);
				}
				if (status.kind === "stopped" && status.reason === "signedOut") {
					this.#events.signedOut(server.id);
				}
				this.#events.changed();
			},
		});
	}
}

function signedInMember(server: SavedServer | undefined): SignedInMember | undefined {
	if (!server?.account || !server.memberId) return undefined;
	return { key: memberKey(server.origin, server.memberId), memberId: server.memberId };
}
