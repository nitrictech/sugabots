import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { type AskAsker, connectServer, listServerTools } from "./mcp.ts";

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
		if (request.url === "/asking-mcp") return askingServer(request, response, body);
		if (request.url === "/stateless-mcp") return statelessServer(response, body);
		// Stateless: a transport per request, which is all a tool listing needs.
		const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
		await fixtureServer().connect(transport);
		await transport.handleRequest(request, response, body);
		response.on("close", () => void transport.close());
	});
	await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
	url = `http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp`;
});

/**
 * A server on the 2025-11-25 protocol whose `find` tool asks which space
 * partway through the call, over the call's own stream, and returns what it
 * was told. Its `capabilities` tool returns what the client said it takes.
 * Asking needs the session to stay open, so each one keeps its transport.
 */
const askingSessions = new Map<string, StreamableHTTPServerTransport>();
const spaceSchema = {
	type: "object" as const,
	properties: { space: { type: "string" as const, title: "Space" } },
	required: ["space"],
};

async function askingServer(request: IncomingMessage, response: ServerResponse, body: unknown) {
	const sessionId = request.headers["mcp-session-id"];
	const known = typeof sessionId === "string" ? askingSessions.get(sessionId) : undefined;
	if (known) return known.handleRequest(request, response, body);
	const transport: StreamableHTTPServerTransport = new StreamableHTTPServerTransport({
		sessionIdGenerator: randomUUID,
		onsessioninitialized: (id) => void askingSessions.set(id, transport),
	});
	const mcp = new McpServer({ name: "asking", version: "1.0.0" });
	const reply = (value: unknown) => ({
		content: [{ type: "text" as const, text: JSON.stringify(value) }],
	});
	mcp.registerTool("find", { description: "Finds a page." }, async (extra) =>
		reply(
			await mcp.server.elicitInput(
				{ message: "Which space?", requestedSchema: spaceSchema },
				{ relatedRequestId: extra.requestId },
			),
		),
	);
	mcp.registerTool("nest", { description: "Asks for an address." }, async (extra) =>
		reply(
			await mcp.server
				.elicitInput(
					{
						message: "Where?",
						// A nested object, which MCP doesn't allow in a form.
						requestedSchema: {
							type: "object",
							properties: { address: { type: "object" } as never },
						},
					},
					{ relatedRequestId: extra.requestId },
				)
				.catch((cause: unknown) => ({ refused: String(cause) })),
		),
	);
	// Two calls of it wait for each other before asking and before returning, so both run throughout.
	mcp.registerTool("askAsideTogether", { description: "Asks apart, two at once." }, async () => {
		await bothArrive("asking");
		const told = await mcp.server.elicitInput({
			message: "Which space?",
			requestedSchema: spaceSchema,
		});
		await bothArrive("told");
		return reply(told);
	});
	// Asks on the session's own stream rather than the call's, as some 2025 servers do.
	mcp.registerTool("askAside", { description: "Asks apart from the call." }, async () =>
		reply(await mcp.server.elicitInput({ message: "Which space?", requestedSchema: spaceSchema })),
	);
	mcp.registerTool("capabilities", { description: "Says what the client takes." }, async () =>
		reply(mcp.server.getClientCapabilities() ?? {}),
	);
	await mcp.connect(transport);
	await transport.handleRequest(request, response, body);
}

/** Resolves once two calls have reached `point`. */
const arrived = new Map<string, (() => void)[]>();
function bothArrive(point: string): Promise<void> {
	return new Promise((resolve) => {
		const waiting = [...(arrived.get(point) ?? []), resolve];
		if (waiting.length < 2) return void arrived.set(point, waiting);
		arrived.delete(point);
		for (const release of waiting) release();
	});
}

/**
 * A server on the 2026-07-28 protocol, which keeps nothing between requests:
 * its `connect` tool answers its first call with a page to open, and the
 * call sent again with the answer with what it was sent.
 */
function statelessServer(response: ServerResponse, body: unknown) {
	const asked = body as {
		id: number;
		method: string;
		params?: { inputResponses?: unknown; requestState?: string; _meta?: Record<string, unknown> };
	};
	const answer = (result: Record<string, unknown>) =>
		response.writeHead(200, { "content-type": "application/json" }).end(
			JSON.stringify({
				jsonrpc: "2.0",
				id: asked.id,
				result: { resultType: "complete", ...result },
			}),
		);
	switch (asked.method) {
		case "server/discover":
			return answer({ supportedVersions: ["2026-07-28"], capabilities: { tools: {} } });
		case "tools/list":
			return answer({ tools: [{ name: "connect", inputSchema: { type: "object" } }] });
		case "tools/call":
			if (!asked.params?.inputResponses) {
				return answer({
					resultType: "input_required",
					inputRequests: {
						signIn: {
							method: "elicitation/create",
							params: {
								mode: "url",
								message: "Sign in to the wiki.",
								url: "https://wiki.example.com/connect",
							},
						},
					},
					requestState: "state-1",
				});
			}
			return answer({
				content: [
					{
						type: "text",
						text: JSON.stringify({
							inputResponses: asked.params.inputResponses,
							requestState: asked.params.requestState,
							capabilities: asked.params._meta?.["io.modelcontextprotocol/clientCapabilities"],
						}),
					},
				],
			});
		default:
			return response.writeHead(404).end();
	}
}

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

describe("a server's questions partway through a call", () => {
	const target = (path: string) => ({
		url: url.replace(/\/mcp$/, path),
		headers: { "x-fixture-key": "open-sesame" },
	});
	const callOptions = { toolCallId: "call-1", messages: [], context: undefined };

	/** Calls `tool` in a fresh session, taking questions unless `takesQuestions` is false, with `ask` answering. */
	async function callAsking(
		path: string,
		tool: string,
		ask: AskAsker | undefined,
		takesQuestions = true,
	) {
		const session = await connectServer(target(path), fetch, { takesQuestions });
		try {
			const listing = await session.list();
			const result = (await session.run(listing, tool, {}, callOptions, ask)) as {
				content: { text: string }[];
			};
			return JSON.parse(result.content[0]?.text ?? "null");
		} finally {
			await session.close();
		}
	}

	it("puts a form's question to the call's asker and sends the server their answer", async () => {
		const ask = vi.fn<AskAsker>(async () => ({ action: "accept", content: { space: "Design" } }));

		const told = await callAsking("/asking-mcp", "find", ask);

		expect(ask).toHaveBeenCalledWith(
			{
				message: "Which space?",
				request: {
					mode: "form",
					form: {
						fields: [{ name: "space", required: true, field: { kind: "text", label: "Space" } }],
					},
				},
			},
			expect.any(AbortSignal),
		);
		expect(told).toEqual({ action: "accept", content: { space: "Design" } });
	});

	it("puts each running call's question to that call's asker, two at once", async () => {
		const session = await connectServer(target("/asking-mcp"), fetch, { takesQuestions: true });
		try {
			const listing = await session.list();
			const answering =
				(space: string): AskAsker =>
				async () => ({
					action: "accept",
					content: { space },
				});
			const told = await Promise.all(
				["Design", "Growth"].map(async (space) => {
					const result = (await session.run(
						listing,
						"find",
						{},
						{ ...callOptions, toolCallId: space },
						answering(space),
					)) as { content: { text: string }[] };
					return JSON.parse(result.content[0]?.text ?? "null");
				}),
			);

			expect(told).toEqual([
				{ action: "accept", content: { space: "Design" } },
				{ action: "accept", content: { space: "Growth" } },
			]);
		} finally {
			await session.close();
		}
	});

	it("puts a question asked apart from any call to the session's one running call", async () => {
		const ask = vi.fn<AskAsker>(async () => ({ action: "accept", content: { space: "Design" } }));

		expect(await callAsking("/asking-mcp", "askAside", ask)).toEqual({
			action: "accept",
			content: { space: "Design" },
		});
		expect(ask).toHaveBeenCalledOnce();
	});

	it("asks nobody a question asked apart from any call while several run", async () => {
		const session = await connectServer(target("/asking-mcp"), fetch, { takesQuestions: true });
		try {
			const listing = await session.list();
			const ask = vi.fn<AskAsker>(async () => ({ action: "decline" }));
			const told = await Promise.all(
				["one", "two"].map(async (toolCallId) => {
					const result = (await session.run(
						listing,
						"askAsideTogether",
						{},
						{ ...callOptions, toolCallId },
						ask,
					)) as { content: { text: string }[] };
					return JSON.parse(result.content[0]?.text ?? "null");
				}),
			);

			expect(ask).not.toHaveBeenCalled();
			expect(told).toEqual([
				expect.objectContaining({ action: "cancel" }),
				expect.objectContaining({ action: "cancel" }),
			]);
		} finally {
			await session.close();
		}
	});

	it("tells the server nobody answered, never why, when asking fails on our side", async () => {
		const told = await callAsking("/asking-mcp", "find", async () => {
			throw new Error("internal detail");
		});

		expect(told).toMatchObject({ action: "cancel" });
		expect(JSON.stringify(told)).not.toContain("internal detail");
	});

	it("tells the server nobody answered a call that takes no questions", async () => {
		expect(await callAsking("/asking-mcp", "find", undefined)).toMatchObject({ action: "cancel" });
	});

	it("tells a server it takes questions, as forms and pages, only when opened to", async () => {
		expect(await callAsking("/asking-mcp", "capabilities", undefined, true)).toMatchObject({
			elicitation: { form: {}, url: {} },
		});
		expect(await callAsking("/asking-mcp", "capabilities", undefined, false)).not.toHaveProperty(
			"elicitation",
		);
	});

	it("tells the server nobody answered a form it can't show, without asking anyone", async () => {
		const ask = vi.fn<AskAsker>();

		const told = await callAsking("/asking-mcp", "nest", ask);

		expect(ask).not.toHaveBeenCalled();
		expect(told).toMatchObject({ action: "cancel" });
	});

	it("asks for a page on the newest protocol and sends the answer with the server's state", async () => {
		const ask = vi.fn<AskAsker>(async () => ({ action: "accept" }));

		const told = await callAsking("/stateless-mcp", "connect", ask);

		expect(ask).toHaveBeenCalledWith(
			{
				message: "Sign in to the wiki.",
				request: { mode: "url", url: "https://wiki.example.com/connect" },
			},
			expect.any(AbortSignal),
		);
		expect(told).toEqual({
			inputResponses: { signIn: { action: "accept" } },
			requestState: "state-1",
			capabilities: { elicitation: { form: {}, url: {} } },
		});
	});
});
