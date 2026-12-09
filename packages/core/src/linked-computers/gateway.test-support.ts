import type { ServerToolDefinitions } from "../providers/connectors/mcp.ts";

export const gatewayTools = [
	{
		name: "notes__read",
		description: "Read a note.",
		inputSchema: { type: "object" },
		annotations: { readOnlyHint: true },
	},
	{
		name: "notes__write",
		description: "Write a note.",
		inputSchema: { type: "object" },
		annotations: { readOnlyHint: false },
	},
] satisfies ServerToolDefinitions;

/** The app's MCP gateway. Each session uses JSON responses and requires no credentials. */
export function gatewayReply(
	request: { method: string; body: string | null },
	call: (params: { name: string; arguments?: unknown }) => Response = () =>
		Response.json({ content: [{ type: "text", text: "A note" }] }),
	tools: ServerToolDefinitions = gatewayTools,
) {
	if (request.method !== "POST" || !request.body) return new Response(null, { status: 405 });
	const rpc = JSON.parse(request.body);
	const answer = (result: unknown) => Response.json({ jsonrpc: "2.0", id: rpc.id, result });
	switch (rpc.method) {
		case "server/discover":
			return Response.json({
				jsonrpc: "2.0",
				id: rpc.id,
				error: { code: -32601, message: "Method not found" },
			});
		case "initialize":
			return answer({
				protocolVersion: rpc.params.protocolVersion,
				capabilities: { tools: {} },
				serverInfo: { name: "Test gateway", version: "1" },
			});
		case "notifications/initialized":
			return new Response(null, { status: 202 });
		case "tools/list":
			return answer({ tools });
		case "tools/call": {
			const response = call(rpc.params);
			return response.headers.get("content-type") === "text/event-stream"
				? response
				: response.json().then(answer);
		}
		default:
			throw new Error(`Unexpected MCP request: ${rpc.method}`);
	}
}
