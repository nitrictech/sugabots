import type { LocalMcpServerResult, LocalMcpServerSummary } from "../local-mcp-servers.ts";

/** What the This computer window can ask of the main process, which its preload exposes as `window.thisComputer`. */
export interface ThisComputerBridge {
	state(): Promise<ThisComputerState>;
	/** Calls `listener` whenever the state may have changed, to ask for it again. */
	onChange(listener: () => void): void;
	addMcpServer(serverId: string, address: string): Promise<LocalMcpServerResult>;
	/** Signs in to a local MCP server in the member's browser, resolving once they're back. */
	signInToMcpServer(serverId: string, handle: string): Promise<LocalMcpServerResult>;
	removeMcpServer(serverId: string, handle: string): Promise<void>;
	/** Links this machine again for an account that removed it from its linked computers. */
	linkAgain(serverId: string): Promise<void>;
}

export interface ThisComputerState {
	/** Each signed-in saved server, with what it links. */
	readonly accounts: readonly AccountLink[];
}

export interface AccountLink {
	readonly serverId: string;
	/** How menus name the saved server: its host and account. */
	readonly label: string;
	readonly link: AccountLinkStatus;
	readonly mcpServers: readonly LocalMcpServerSummary[];
}

/** `removed` when the account removed this machine from its linked computers, until the member links it again. */
export type AccountLinkStatus = "online" | "connecting" | "signedOut" | "replaced" | "removed";

export const thisComputerIpc = {
	state: "this-computer:state",
	changed: "this-computer:changed",
	addMcpServer: "this-computer:add-mcp-server",
	signInToMcpServer: "this-computer:sign-in-to-mcp-server",
	removeMcpServer: "this-computer:remove-mcp-server",
	linkAgain: "this-computer:link-again",
} as const;
