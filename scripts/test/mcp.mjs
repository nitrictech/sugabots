import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { eventually } from "./standalone.mjs";

const sdk = createRequire(new URL("../../packages/core/package.json", import.meta.url));
const { Server } = sdk("@modelcontextprotocol/sdk/server/index.js");
const { StreamableHTTPServerTransport } = sdk("@modelcontextprotocol/sdk/server/streamableHttp.js");
const { ListToolsRequestSchema, CallToolRequestSchema } = sdk("@modelcontextprotocol/sdk/types.js");

const tool = {
	name: "conditions",
	description: "Weather on this trail",
	annotations: { readOnlyHint: true },
	inputSchema: {
		type: "object",
		properties: { trail: { $ref: "#/$defs/name" } },
		$defs: { name: { type: "string" } },
		required: ["trail"],
		additionalProperties: false,
	},
	outputSchema: {
		type: "object",
		properties: { forecast: { type: "string" } },
		required: ["forecast"],
	},
};

// Serve the tool on the second page. Exercise the HTTP transport and JSON
// schema discovery inside the Worker, without contacting a live provider.
export async function checkConnector({ json, projectPath }) {
	const calls = [];
	const http = createServer(async (request, response) => {
		if (request.url !== "/mcp") return response.writeHead(404).end();
		if (request.method !== "POST") return response.writeHead(405).end();
		let payload = "";
		for await (const part of request) payload += part;
		const server = new Server({ name: "notes", version: "1.0.0" }, { capabilities: { tools: {} } });
		server.setRequestHandler(ListToolsRequestSchema, async ({ params }) =>
			params?.cursor === "next"
				? { tools: [tool] }
				: { tools: [{ ...tool, name: "forecast" }], nextCursor: "next" },
		);
		server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
			calls.push([params.name, params.arguments]);
			return {
				content: [{ type: "text", text: "Trail report received" }],
				structuredContent: { forecast: "north track closed" },
			};
		});
		const transport = new StreamableHTTPServerTransport({
			sessionIdGenerator: undefined,
			enableJsonResponse: true,
		});
		response.on("close", () => server.close());
		await server.connect(transport);
		await transport.handleRequest(request, response, JSON.parse(payload));
	});
	http.listen(0, "127.0.0.1");
	await once(http, "listening");
	try {
		const url = `http://127.0.0.1:${http.address().port}/mcp`;
		const path = `${projectPath}/connectors`;
		const test = await json(`${path}/test`, { url });
		assert.equal(test.reachable, true);
		assert.equal(test.tools, 2);
		const connector = await json(path, { connector: { kind: "mcp", name: "Notes", url } }, 201);
		const grants = `${projectPath}/bot-connectors`;
		const [grant] = (await json(grants)).filter((entry) => entry.id === connector.id);
		assert.equal(grant.on, false);
		const ask = async () => {
			const { chat } = await json(
				`${projectPath}/chats`,
				{ retryKey: crypto.randomUUID(), message: "Check the weather" },
				201,
			);
			return eventually(
				async () => (await json(`/chats/${chat.id}`)).messages.at(-1),
				(entry) => entry.status === "complete",
				"MCP reply",
			);
		};
		await ask();
		assert.deepEqual(calls, []);
		const enabled = await json(
			`${grants}/${connector.id}`,
			{ botId: grant.botId, addressRevision: grant.addressRevision, on: true },
			200,
			"PUT",
		);
		assert.equal(enabled.on, true);
		const reply = await ask();
		assert.deepEqual(calls, [["conditions", { trail: "Elm" }]]);
		assert.equal(reply.content, "Avoid the north track.");
		await json(`${path}/${connector.id}`, undefined, 204, "DELETE");
		console.log("MCP discovery, explicit bot access and structured result through the model");
	} finally {
		http.closeAllConnections();
		http.close();
	}
}
