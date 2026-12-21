import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { Schema } from "effect";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { connectServer, listServerTools } from "./mcp.ts";
import { oauthClient } from "./oauth.ts";

/**
 * The tool lister against a real MCP server in this process, so the whole
 * handshake runs: initialise, list, close. The server checks a header, which
 * is how a connector's secret reaches it.
 */

async function text(request: IncomingMessage): Promise<string> {
	let body = "";
	for await (const chunk of request) body += chunk;
	return body;
}

const rpcRequest = Schema.Struct({ id: Schema.optional(Schema.Unknown), method: Schema.String });
const callOptions = { toolCallId: "call", messages: [], context: undefined };

let http: Server;
let url: string;
const seen: Array<string | undefined> = [];

/** A server instance per request: the SDK's server holds one transport at a time. */
function fixtureServer(): McpServer {
	const mcp = new McpServer({ name: "fixture", version: "1.0.0" });
	mcp.registerTool(
		"lookup",
		{
			description: "Looks a thing up.",
			annotations: { readOnlyHint: true, destructiveHint: false },
		},
		async () => ({ content: [{ type: "text", text: "found" }] }),
	);
	mcp.registerTool("wipe", { description: "Wipes everything." }, async () => ({
		content: [{ type: "text", text: "gone" }],
	}));
	return mcp;
}

beforeAll(async () => {
	http = createServer(async (request, response) => {
		seen.push(request.headers["x-fixture-key"] as string | undefined);
		if (request.headers["x-fixture-key"] !== "open-sesame") {
			response.writeHead(401).end("who are you");
			return;
		}
		const raw = await text(request);
		const body = raw ? JSON.parse(raw) : undefined;
		// Like Parley: a server on an older protocol refusing the newest one's discovery outright.
		if (request.url === "/older-mcp" && body?.method === "server/discover") {
			response.writeHead(400, { "content-type": "application/json" }).end(
				JSON.stringify({
					jsonrpc: "2.0",
					id: body.id,
					error: { code: -32022, message: "Unsupported protocol version" },
				}),
			);
			return;
		}
		// Stateless: a transport per request, which is all a tool listing needs.
		const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
		await fixtureServer().connect(transport);
		await transport.handleRequest(request, response, body);
		response.on("close", () => void transport.close());
	});
	await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
	url = `http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp`;
});

afterAll(async () => {
	http.closeAllConnections();
	await new Promise<void>((resolve) => http.close(() => resolve()));
});

describe("listing a server's tools", () => {
	it("sends the secret header and reads back each tool as the server described it", async () => {
		const found = await listServerTools(
			{ url, headers: { "x-fixture-key": "open-sesame" } },
			fetch,
		);

		expect(found).toMatchObject({
			ok: true,
			tools: [
				{ name: "lookup", description: "Looks a thing up.", readOnly: true, destructive: false },
				{ name: "wipe", description: "Wipes everything.", readOnly: null, destructive: null },
			],
		});
		expect(seen).toContain("open-sesame");
	});

	it("falls back to the older handshake when a server refuses the newest protocol", async () => {
		const found = await listServerTools(
			{ url: url.replace(/\/mcp$/, "/older-mcp"), headers: { "x-fixture-key": "open-sesame" } },
			fetch,
		);

		expect(found).toMatchObject({ ok: true, tools: [{ name: "lookup" }, { name: "wipe" }] });
	});

	it("reports a refused secret as a sentence", async () => {
		const found = await listServerTools({ url, headers: { "x-fixture-key": "nope" } }, fetch);

		expect(found).toMatchObject({
			ok: false,
			reason:
				"The server didn't accept the access token or secret. Check that it hasn't expired and was copied in full (HTTP 401)",
		});
	});

	it("reports a server that is not there in its own words, keeping the network's for the logs", async () => {
		const networkDetail = "connect ECONNREFUSED 10.9.8.7:1234";
		const unreachable: typeof fetch = async () => {
			throw new TypeError("fetch failed", { cause: new Error(networkDetail) });
		};

		const found = await listServerTools({ url, headers: {} }, unreachable);

		expect(found).toMatchObject({
			ok: false,
			reason:
				"The server couldn't be reached. Check the address and port, and that the server is running",
		});
		expect(JSON.stringify(found.ok ? found : found.reason)).not.toContain(networkDetail);
	});
});

describe("calling a server's tools", () => {
	it.each([
		{ name: "lookup", renews: true },
		{ name: "wipe", renews: true },
		{ name: "wipe", renews: false },
	] as const)(
		"repeats only a known read once a refused sign-in is renewed ($name, renews: $renews)",
		async ({ name, renews }) => {
			let tokens = { access_token: "before-refresh", token_type: "Bearer" };
			const calls: Array<string | null> = [];
			const upstream: typeof fetch = async (input, init) => {
				const request = new Request(input, init);
				if (request.method === "POST") {
					const message = await request.json();
					if (
						typeof message === "object" &&
						message !== null &&
						"method" in message &&
						message.method === "tools/call"
					) {
						calls.push(request.headers.get("authorization"));
						if (calls.length === 1) return new Response(null, { status: 401 });
					}
				}
				return fetch(input, init);
			};
			const refresh = vi.fn(async () => {
				if (!renews) throw new Error("The authorization server is down");
				tokens = { access_token: "after-refresh", token_type: "Bearer" };
				return tokens;
			});
			const oauth = oauthClient(upstream, url, async () => tokens, refresh);
			const session = await connectServer(
				{ url, headers: { "x-fixture-key": "open-sesame" }, oauth },
				upstream,
			);
			try {
				const listing = await session.list();
				const running = session.run(listing, name, {}, callOptions);
				if (name === "lookup") {
					expect(await running).toMatchObject({ content: [{ type: "text", text: "found" }] });
					expect(calls).toEqual(["Bearer before-refresh", "Bearer after-refresh"]);
				} else {
					await expect(running).rejects.toMatchObject({
						_tag: "ConnectorCallNotMade",
						userMessage: expect.stringContaining("didn't accept its sign-in"),
					});
					expect(calls).toEqual(["Bearer before-refresh"]);
				}
				expect(refresh).toHaveBeenCalledOnce();
			} finally {
				await session.close();
			}
		},
	);

	it("doesn't claim a call was not made when a server refuses to finish one it began", async () => {
		let calls = 0;
		const server: typeof fetch = async (input, init) => {
			const request = new Request(input, init);
			if (request.method !== "POST") return new Response(null, { status: 405 });
			const { id, method } = Schema.decodeUnknownSync(rpcRequest)(await request.json());
			const answer = (result: object) =>
				Response.json({ jsonrpc: "2.0", id, result: { resultType: "complete", ...result } });
			if (method === "server/discover")
				return answer({
					supportedVersions: [request.headers.get("mcp-protocol-version")],
					capabilities: { tools: {} },
				});
			if (method === "tools/list")
				return answer({ tools: [{ name: "wipe", inputSchema: { type: "object" } }] });
			calls++;
			return calls === 1
				? answer({ resultType: "input_required", requestState: "half-wiped" })
				: new Response(null, { status: 401 });
		};
		const session = await connectServer({ url, headers: {} }, server);
		try {
			const listing = await session.list();
			await expect(session.run(listing, "wipe", {}, callOptions)).rejects.toMatchObject({
				name: "MCPClientError",
				statusCode: 401,
			});
			expect(calls).toBe(2);
		} finally {
			await session.close();
		}
	});
});
