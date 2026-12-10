import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import {
	CallToolRequestSchema,
	ErrorCode,
	ListToolsRequestSchema,
	McpError,
	type Tool,
} from "@modelcontextprotocol/sdk/types.js";
import { callFolderTool, FOLDER_TOOLS_HANDLE, folderTools } from "./folder-tools.ts";
import type { LocalMcpServers, LocalMcpServerTools } from "./local-mcp-servers.ts";
import type { TrustedFolder } from "./trusted-folders.ts";

/** The only path the app's own MCP server answers at. */
const GATEWAY_PATH = "/mcp";

/** Between a local MCP server's handle and its tool's own name, in the names the gateway lists. */
const TOOL_NAME_SEPARATOR = "__";

const HTTP_NOT_FOUND = 404;
const HTTP_METHOD_NOT_ALLOWED = 405;

/**
 * Answers a request to the app's own MCP server, which offers the tools of
 * `servers` as `<handle>__<tool>` and forwards each call to its server, and,
 * with any `trustedFolders`, the app's own tools for working in them, under
 * {@link FOLDER_TOOLS_HANDLE}.
 *
 * Each request is served by an MCP server and transport of its own, in the
 * transport's stateless mode, so no session outlives the request it came with
 * and nothing is left behind when the link closes. Stateless mode has no
 * stream for the server to send notifications on, so the gateway sends no
 * `tools/list_changed`; the link's `toolsChanged` tells the Sugabots server
 * instead.
 */
export async function serveMcpGateway(
	servers: LocalMcpServers,
	trustedFolders: readonly TrustedFolder[],
	request: Request,
	version: string,
): Promise<Response> {
	if (new URL(request.url).pathname !== GATEWAY_PATH) {
		return new Response(null, { status: HTTP_NOT_FOUND });
	}
	// GET would open a stream for notifications, which a stateless server never sends.
	if (request.method !== "POST") {
		return new Response(null, { status: HTTP_METHOD_NOT_ALLOWED, headers: { allow: "POST" } });
	}
	const server = new Server(
		{ name: "sugabots-desktop", title: "Sugabots desktop app", version },
		{ capabilities: { tools: {} } },
	);
	server.setRequestHandler(ListToolsRequestSchema, async (_request, extra) => ({
		tools: gatewayTools([
			{ handle: FOLDER_TOOLS_HANDLE, tools: folderTools(trustedFolders) },
			...(await servers.availableTools(AbortSignal.any([extra.signal, request.signal]))),
		]),
	}));
	server.setRequestHandler(CallToolRequestSchema, async ({ params }, extra) => {
		const separator = params.name.indexOf(TOOL_NAME_SEPARATOR);
		if (separator < 0) throw new McpError(ErrorCode.InvalidParams, `No tool ${params.name}`);
		const handle = params.name.slice(0, separator);
		const toolName = params.name.slice(separator + TOOL_NAME_SEPARATOR.length);
		const signal = AbortSignal.any([extra.signal, request.signal]);
		if (handle !== FOLDER_TOOLS_HANDLE) {
			return servers.callTool(handle, toolName, params.arguments, signal);
		}
		if (trustedFolders.length === 0) {
			throw new McpError(ErrorCode.InvalidParams, `No tool ${params.name}`);
		}
		return callFolderTool(trustedFolders, toolName, params.arguments, signal);
	});
	const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
	await server.connect(transport);
	// The transport doesn't watch the request's signal, so a cancelled request is given up on here.
	const cancelled = new Promise<never>((_resolve, reject) => {
		if (request.signal.aborted) reject(request.signal.reason);
		request.signal.addEventListener("abort", () => reject(request.signal.reason), { once: true });
	});
	cancelled.catch(() => {});
	try {
		return await Promise.race([transport.handleRequest(request), cancelled]);
	} finally {
		// With JSON responses, the response is whole by the time it is returned.
		await server.close();
	}
}

function gatewayTools(servers: readonly LocalMcpServerTools[]): Tool[] {
	return servers.flatMap(({ handle, tools }) =>
		tools.map((tool) => ({ ...tool, name: `${handle}${TOOL_NAME_SEPARATOR}${tool.name}` })),
	);
}
