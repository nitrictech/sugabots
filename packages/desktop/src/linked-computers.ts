import { app } from "electron";
import { savedServerSession } from "./app-window.ts";
import { LinkedComputerLink, type LinkStatus } from "./linked-computer-link.ts";
import { LocalMcpServerFile, LocalMcpServers } from "./local-mcp-servers.ts";
import { serveMcpGateway } from "./mcp-gateway.ts";
import {
	linkedAccount,
	type SavedServer,
	type SavedServers,
	type ServerId,
	serverById,
	serverLabel,
} from "./saved-servers.ts";
import type { AccountLink, AccountLinkStatus, ThisComputerState } from "./this-computer/bridge.ts";

/** What the linked computers leave to the rest of the app. */
export interface LinkedComputersEvents {
	/** Something the This computer window shows changed. */
	changed(): void;
	/** The account `id` is signed in as removed this machine from its linked computers. */
	removed(id: ServerId): void;
	/** The server ended the link because its session was signed out, which the account's sign-in watch should check. */
	signedOut(id: ServerId): void;
}

interface HeldLink {
	/** The account it was registered for; one signed in as another needs a link of its own. */
	readonly account: string;
	readonly link: LinkedComputerLink;
}

/**
 * This machine as a linked computer of each signed-in saved server: the link
 * the app holds to it, and the local MCP servers its gateway offers there.
 */
export class LinkedComputers {
	readonly #file: LocalMcpServerFile;
	readonly #events: LinkedComputersEvents;
	readonly #links = new Map<ServerId, HeldLink>();
	readonly #localServers = new Map<ServerId, Promise<LocalMcpServers>>();

	private constructor(file: LocalMcpServerFile, events: LinkedComputersEvents) {
		this.#file = file;
		this.#events = events;
	}

	static async load(events: LinkedComputersEvents): Promise<LinkedComputers> {
		return new LinkedComputers(await LocalMcpServerFile.load(), events);
	}

	/**
	 * Holds a link for each saved server signed in as an account that hasn't
	 * removed this machine, and closes the rest. A link the server stopped
	 * stays stopped until the server is signed in as another account, or
	 * signed out and in again.
	 */
	update(saved: SavedServers): void {
		for (const server of saved.servers) {
			const held = this.#links.get(server.id);
			const account = linkedAccount(server);
			if (held?.account === account) continue;
			held?.link.stop();
			this.#links.delete(server.id);
			if (account) this.#links.set(server.id, { account, link: this.#startLink(server) });
		}
		for (const [id, held] of this.#links) {
			if (serverById(saved, id)) continue;
			held.link.stop();
			this.#links.delete(id);
		}
		this.#events.changed();
	}

	/** Closes the link of a saved server being removed, and deletes its local MCP servers. */
	async forget(id: ServerId): Promise<void> {
		this.#links.get(id)?.link.stop();
		this.#links.delete(id);
		const servers = this.#localServers.get(id);
		this.#localServers.delete(id);
		(await servers)?.close();
		await this.#file.forget(id);
	}

	/** The local MCP servers the member added for the saved server `id`. */
	localServers(id: ServerId): Promise<LocalMcpServers> {
		let servers = this.#localServers.get(id);
		if (!servers) {
			servers = LocalMcpServers.load(id, this.#file, () => this.#events.changed());
			this.#localServers.set(id, servers);
		}
		return servers;
	}

	/** What the This computer window shows: every signed-in saved server, its link and its local MCP servers. */
	async state(saved: SavedServers): Promise<ThisComputerState> {
		const signedIn = saved.servers.filter((server) => server.account !== undefined);
		const accounts = await Promise.all(
			signedIn.map(
				async (server): Promise<AccountLink> => ({
					serverId: server.id,
					label: serverLabel(saved, server),
					link: this.#linkStatus(server),
					mcpServers: (await this.localServers(server.id)).list(),
				}),
			),
		);
		return { accounts };
	}

	#linkStatus(server: SavedServer): AccountLinkStatus {
		if (!linkedAccount(server)) return "removed";
		const status: LinkStatus = this.#links.get(server.id)?.link.status ?? { kind: "connecting" };
		return status.kind === "stopped" ? status.reason : status.kind;
	}

	#startLink(server: SavedServer): LinkedComputerLink {
		return new LinkedComputerLink({
			session: savedServerSession(server.id),
			origin: server.origin,
			machineKey: server.machineKey,
			serve: async (request) =>
				serveMcpGateway(await this.localServers(server.id), request, app.getVersion()),
			statusChanged: (status) => {
				if (status.kind === "stopped" && status.reason === "removed") {
					this.#events.removed(server.id);
				}
				if (status.kind === "stopped" && status.reason === "signedOut") {
					this.#events.signedOut(server.id);
				}
				this.#events.changed();
			},
		});
	}
}
