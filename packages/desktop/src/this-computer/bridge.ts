import type { LocalMcpServerSummary } from "../local-mcp-servers.ts";
import type { DesktopResult } from "../result.ts";

/** What the This computer page can ask of the main process, which its preload exposes as `window.thisComputer`. */
export interface ThisComputerBridge {
	state(): Promise<ThisComputerState>;
	/** Calls `listener` whenever the state may have changed, to ask for it again. */
	onChange(listener: () => void): void;
	/** Calls `listener` with a member key when the page is asked to show that member's account, after it has opened. */
	onShowAccount(listener: (memberKey: string) => void): void;
	/** Closes the page, returning to the one under it in the app window. */
	back(): void;
	addMcpServer(input: { memberKey: string; address: string }): Promise<DesktopResult>;
	/** Signs in to a local MCP server in the member's browser, resolving once they're back. */
	signInToMcpServer(input: { memberKey: string; handle: string }): Promise<DesktopResult>;
	removeMcpServer(input: { memberKey: string; handle: string }): Promise<void>;
	/** Links this machine again for a member who removed it from their linked computers, or whose server refused it. */
	linkAgain(input: { memberKey: string }): Promise<void>;
	/** Asks the member for a folder to trust, with the system's folder picker. */
	addTrustedFolder(input: { memberKey: string }): Promise<DesktopResult>;
	removeTrustedFolder(input: { memberKey: string; folder: string }): Promise<void>;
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

/**
 * `removed` when the member removed this machine from their linked computers,
 * and `refused` when the server wouldn't register it, until the member links
 * it again.
 */
export type LinkState = "online" | "connecting" | "signedOut" | "replaced" | "removed" | "refused";

export const thisComputerIpc = {
	state: "this-computer:state",
	changed: "this-computer:changed",
	showAccount: "this-computer:show-account",
	back: "this-computer:back",
	addMcpServer: "this-computer:add-mcp-server",
	signInToMcpServer: "this-computer:sign-in-to-mcp-server",
	removeMcpServer: "this-computer:remove-mcp-server",
	linkAgain: "this-computer:link-again",
	addTrustedFolder: "this-computer:add-trusted-folder",
	removeTrustedFolder: "this-computer:remove-trusted-folder",
} as const;

/** Each request's handler, keyed by the name its IPC message is sent under. The other names carry notifications. */
export type ThisComputerHandlers = {
	[Method in Exclude<
		keyof ThisComputerBridge,
		"onChange" | "onShowAccount"
	> as (typeof thisComputerIpc)[Method]]: ThisComputerBridge[Method];
};
