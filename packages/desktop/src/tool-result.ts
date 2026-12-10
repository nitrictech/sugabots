import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

export function toolError(text: string): CallToolResult {
	return { content: [{ type: "text", text }], isError: true };
}
