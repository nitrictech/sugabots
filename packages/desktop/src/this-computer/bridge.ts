import type { LocalMcpServerResult, LocalMcpServerSummary } from "../local-mcp-servers.ts";

/** What the This computer window can ask of the main process, which its preload exposes as `window.thisComputer`. */
export interface ThisComputerBridge {
	state(): Promise<ThisComputerState>;
	/** Calls `listener` whenever the state may have changed, to ask for it again. */
	onChange(listener: () => void): void;
	addMcpServer(memberKey: string, address: string): Promise<LocalMcpServerResult>;
	/** Signs in to a local MCP server in the member's browser, resolving once they're back. */
	signInToMcpServer(memberKey: string, handle: string): Promise<LocalMcpServerResult>;
	removeMcpServer(memberKey: string, handle: string): Promise<void>;
	/** Links this machine again for a member who removed it from their linked computers, or whose server refused it. */
	linkAgain(memberKey: string): Promise<void>;
	/** Asks the member for a folder to trust, with the system's folder picker. */
	addTrustedFolder(memberKey: string): Promise<TrustFolderResult>;
	removeTrustedFolder(memberKey: string, folder: string): Promise<void>;
}

export interface ThisComputerState {
	/** Each signed-in saved server, with what it links. */
	readonly accounts: readonly SignedInAccount[];
	/** How commands in trusted folders are confined on this machine, and whether that needs the member's attention. */
	readonly commands: CommandsSummary;
}

export interface CommandsSummary {
	readonly text: string;
	readonly warning: boolean;
}

export interface SignedInAccount {
	readonly serverId: string;
	/** The member the saved server is signed in as, whose link and local MCP servers these are. */
	readonly memberKey: string;
	/** How menus name the saved server: its host and account. */
	readonly label: string;
	readonly link: LinkState;
	readonly mcpServers: readonly LocalMcpServerSummary[];
	/** The folders the member trusts the app's own tools to work in, by real path. */
	readonly trustedFolders: readonly TrustedFolderState[];
}

/** A trusted folder, and whether it was moved or replaced since the member trusted it, which stops the tools using it. */
export interface TrustedFolderState {
	readonly path: string;
	readonly changed: boolean;
}

export type TrustFolderResult =
	| { readonly ok: true }
	| { readonly ok: false; readonly message: string };

/**
 * `removed` when the member removed this machine from their linked computers,
 * and `refused` when the server wouldn't register it, until the member links
 * it again.
 */
export type LinkState = "online" | "connecting" | "signedOut" | "replaced" | "removed" | "refused";

export const thisComputerIpc = {
	state: "this-computer:state",
	changed: "this-computer:changed",
	addMcpServer: "this-computer:add-mcp-server",
	signInToMcpServer: "this-computer:sign-in-to-mcp-server",
	removeMcpServer: "this-computer:remove-mcp-server",
	linkAgain: "this-computer:link-again",
	addTrustedFolder: "this-computer:add-trusted-folder",
	removeTrustedFolder: "this-computer:remove-trusted-folder",
} as const;
