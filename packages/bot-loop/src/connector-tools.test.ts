import { inspect } from "node:util";
import { ActionForbidden, ResourceHidden } from "@sugabots/contracts/errors/proofs";
import { toolCallPartSchema } from "@sugabots/contracts/messages";
import {
	seedAutomation,
	seedBot,
	seedConnector,
	seedMember,
	seedMessage,
	seedProject,
	seedProjectChat,
	seedRun,
	seedTurnAnswering,
	setRole,
} from "@sugabots/core/authentication/seed.test-support";
import { ConnectorCatalog } from "@sugabots/core/chats/tools/connector-catalog";
import { CALL_TOOL } from "@sugabots/core/chats/tools/tool-search/tool";
import {
	aChatWithConnectorAwaitingReply,
	releaseTurn,
	runningTurns,
	waitingTurns,
} from "@sugabots/core/chats/turns/testing";
import { Turns } from "@sugabots/core/chats/turns/turns";
import type { CommittedEvent } from "@sugabots/core/database/events/outbox";
import { bot, connector, connectorGrant, membership } from "@sugabots/core/database/schema";
import { closeDatabase, onDatabase, runOnPostgres } from "@sugabots/core/database/testing";
import { asMember } from "@sugabots/core/operations/chats/testing";
import { authenticators, principals } from "@sugabots/core/proofs/world.test-support";
import { ConnectorStore } from "@sugabots/core/providers/connectors/connector-store";
import {
	egressToGitHub,
	gitHubSetupAt,
	installedConnector,
	json,
	listsRepositories,
	mintsTokens,
	standInGitHub,
} from "@sugabots/core/providers/connectors/github/github.test-support";
import { Models } from "@sugabots/core/providers/models/models";
import { DisplayName } from "@sugabots/errors";
import { type JSONSchema7, jsonSchema, tool } from "ai";
import { eq } from "drizzle-orm";
import { Context, Effect, Layer, Logger, References, Schema } from "effect";
import { afterAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import {
	botLoopOnPostgres,
	calling,
	callsOf,
	failedCall,
	parkedCallOf,
	resumeAt,
	scriptedSteps,
	storedReply,
	storedTurn,
	toolResultFor,
	wikiWipe,
} from "./testing.ts";

const rpcRequest = Schema.Struct({ id: Schema.optional(Schema.Unknown), method: Schema.String });

/** An MCP server offering `wipe`, answering each call to it with `answerCall` until it is stopped. */
function wikiServer(answerCall: (id: unknown) => Response) {
	let calls = 0;
	let stopped = false;
	return {
		toolCalls: () => calls,
		stop: () => {
			stopped = true;
		},
		fetch: async (input: string | URL | Request, init?: RequestInit) => {
			if (stopped) throw new TypeError("The server is stopped");
			const request = new Request(input, init);
			if (request.method !== "POST") return new Response(null, { status: 405 });
			const { id, method } = Schema.decodeUnknownSync(rpcRequest)(await request.json());
			const answer = (result: object) =>
				Response.json({
					jsonrpc: "2.0",
					id,
					result: { resultType: "complete", ...result },
				});
			if (method === "server/discover")
				return answer({
					supportedVersions: [request.headers.get("mcp-protocol-version")],
					capabilities: { tools: {} },
				});
			if (method === "tools/list")
				return answer({
					tools: [{ name: "wipe", description: "Wipe", inputSchema: { type: "object" } }],
				});
			calls++;
			return answerCall(id);
		},
	};
}

/**
 * Connector tools through the bot loop on Postgres: calls parked for
 * approval or refused as each tool's live access says, the sessions a turn
 * keeps, and what the model is told.
 */
describe.skipIf(!process.env.DATABASE_URL)(
	"a turn's connector tools, against Postgres",
	async () => {
		const delivered: CommittedEvent[] = [];
		let afterCommit: ((events: readonly CommittedEvent[]) => Promise<void>) | undefined;
		const loop = await botLoopOnPostgres(delivered, async (events) => afterCommit?.(events));
		const chatsAs = (memberId: string) => asMember(loop.call, memberId);
		let chatId: string;
		let workspaceId: string;
		let connectorId: string;
		let projectId: string;
		let botId: string;
		let adminId: string;

		afterAll(async () => {
			await closeDatabase();
		});

		beforeEach(async () => {
			({ chatId, workspaceId, connectorId, botId, adminId, projectId } =
				await aChatWithConnectorAwaitingReply(chatsAs));
			delivered.length = 0;
			afterCommit = undefined;
		});

		/** The connector tool `wiki__wipe` of the connector `installedId`, with `access`, running `execute`. */
		const wiki = (
			access: "allow" | "ask" | "off",
			execute: Parameters<typeof wikiWipe>[2],
			installedId = connectorId,
		) => wikiWipe(installedId, access, execute);

		it.each(["editor", "viewer"] as const)(
			"rechecks the asker’s permission as %s before making an approved connector write",
			async (role) => {
				const execute = vi.fn(async () => ({ removed: true }));
				const outside = {
					connectorTools: wiki("ask", execute),
				};
				const { model, requests } = scriptedSteps(
					{
						text: ["I need approval."],
						calls: [
							{
								toolCallId: "sdk-1",
								toolName: CALL_TOOL,
								input: { tool: "wiki__wipe", arguments: {} },
							},
						],
					},
					{ text: [" Wiped."] },
				);

				const ran = await loop.runTurn(chatId, { model, ...outside });

				expect(ran.outcomes).toEqual([
					{ _tag: "Waiting", approvals: [expect.any(String)], taken: true },
				]);
				expect(execute).not.toHaveBeenCalled();
				expect(await storedTurn(ran.turnId)).toMatchObject({ status: "waiting" });
				const [parked] = await callsOf(ran.turnId);
				expect(parked).toMatchObject({
					tool: "wiki__wipe",
					step: 0,
					approvalStatus: "pending",
					writeOrDelete: true,
				});
				if (!parked) throw new Error("no call parked");

				await expect(
					chatsAs(adminId).decide({ toolCallId: parked.id, decision: "allow_chat" }),
				).rejects.toMatchObject({ _tag: "ActionForbidden" });
				await chatsAs(adminId).decide({ toolCallId: parked.id, decision: "allow_once" });
				await setRole(workspaceId, adminId, role);
				// The workflow resumes the turn: it authenticates it again and takes the next step.
				const principal = await ran.authentication.authenticate(ran.turnId);
				const next = await ran.steps.step(ran.run.request, principal, {
					turnId: ran.turnId,
					attempt: 0,
					step: 1,
				});

				expect(next).toEqual({ _tag: "Finished" });
				if (role === "viewer") {
					expect(execute).not.toHaveBeenCalled();
					expect(await callsOf(ran.turnId)).toMatchObject([
						{
							status: "failed",
							approvalStatus: "allowed",
							decidedById: adminId,
							output: { _tag: "ActionForbidden", isRetryable: false },
						},
					]);
					return;
				}
				expect(execute).toHaveBeenCalledOnce();
				expect(requests).toHaveLength(2);
				expect(JSON.stringify(requests[1]?.continuationMessages)).toContain('"removed":true');
				expect(await callsOf(ran.turnId)).toMatchObject([
					{ approvalStatus: "allowed", status: "completed", output: { removed: true } },
				]);
				expect(await storedReply(ran.turnId)).toMatchObject({
					status: "complete",
					content: "I need approval. Wiped.",
				});
			},
		);

		it("keeps the member's Allow when a live proof refuses the call before dispatch", async () => {
			const execute = vi.fn(async () => ({ removed: true }));
			const { model } = calling(CALL_TOOL, { tool: "wiki__wipe", arguments: {} });
			const ran = await loop.runTurn(chatId, { model, connectorTools: wiki("ask", execute) });
			const [parked] = await callsOf(ran.turnId);
			if (!parked) throw new Error("No call parked");
			await chatsAs(adminId).decide({ toolCallId: parked.id, decision: "allow_once" });
			afterCommit = async () => {
				const [current] = await callsOf(ran.turnId);
				if (current?.status !== "running") return;
				afterCommit = undefined;
				await onDatabase((db) =>
					db
						.update(connector)
						.set({ toolAccess: { wipe: "off" } })
						.where(eq(connector.id, connectorId)),
				);
			};
			await resumeAt(ran, 1);
			expect(execute).not.toHaveBeenCalled();
			expect(await callsOf(ran.turnId)).toMatchObject([
				{
					status: "failed",
					approvalStatus: "allowed",
					decidedById: adminId,
					output: { _tag: "ApprovalRefused", isRetryable: false },
				},
			]);
		});

		it.each([
			"connector deleted",
			"connector disabled",
			"off in the project",
			"address changed in the project",
			"configuration changed",
			"tool off",
			"tool off by default",
		] as const)("closes the approval on Allow and wakes the turn after %s", async (change) => {
			let sourceChatId = chatId;
			if (change === "off in the project" || change === "address changed in the project") {
				const projectId = await seedProject(workspaceId, { managers: [adminId], leadBotId: botId });

				await onDatabase((db) =>
					db.update(connector).set({ projectId }).where(eq(connector.id, connectorId)),
				);
				await onDatabase((db) =>
					db.insert(connectorGrant).values({ projectId, botId, connectorId, addressRevision: 1 }),
				);
				const started = await chatsAs(adminId).startProjectChat({
					projectId,
					retryKey: crypto.randomUUID(),
					message: "Remove outdated pages from the wiki.",
				});
				sourceChatId = started.chat.id;
			}

			const execute = vi.fn(async () => ({ removed: true }));
			const { model, requests } = calling(CALL_TOOL, { tool: "wiki__wipe", arguments: {} });
			const workflow = await loop.runWorkflow(sourceChatId, {
				model,
				connectorTools: wiki("ask", execute),
			});
			await workflow.suspended();
			const { turnId, parked } = await parkedCallOf(workflow.executionId);
			expect(parked).toMatchObject({ connectorId, approvalStatus: "pending" });

			if (change === "connector deleted") {
				await onDatabase((db) => db.delete(connector).where(eq(connector.id, connectorId)));
			} else if (change === "off in the project") {
				await onDatabase((db) =>
					db.delete(connectorGrant).where(eq(connectorGrant.connectorId, connectorId)),
				);
			} else {
				const changes = {
					"connector disabled": { enabled: false, configurationRevision: 2 },
					"address changed in the project": { addressRevision: 2, configurationRevision: 2 },
					"configuration changed": { configurationRevision: 2 },
					"tool off": { toolAccess: { wipe: "off" as const } },
					"tool off by default": {
						toolAccess: {},
						tools: [{ name: "wipe", description: null, readOnly: false, destructive: true }],
					},
				};
				await onDatabase((db) =>
					db.update(connector).set(changes[change]).where(eq(connector.id, connectorId)),
				);
			}

			const switchedOff = change !== "connector deleted" && change !== "configuration changed";
			const error = switchedOff
				? "This approval was closed because the connector is off or its tool is set to Deny."
				: "This approval was closed because the connector or its tool settings changed.";
			await expect(
				chatsAs(adminId).decide({ toolCallId: parked.id, decision: "allow_once" }),
			).rejects.toMatchObject({
				reason: switchedOff ? "connectorOff" : "connectorChanged",
				userMessage: error,
			});
			await workflow.completed();
			expect(await callsOf(turnId)).toMatchObject([
				{ id: parked.id, status: "failed", approvalStatus: "denied", decidedById: null, error },
			]);
			expect(await chatsAs(adminId).approvals(workspaceId)).toMatchObject({
				waiting: [],
				answered: [
					{
						call: {
							id: parked.id,
							error,
							approval: { closedBecause: switchedOff ? "connectorOff" : "connectorChanged" },
						},
						answer: { status: "closed", closedAt: expect.any(String) },
					},
				],
			});
			expect(JSON.stringify(requests[1]?.continuationMessages)).toContain(error);
			expect(execute).not.toHaveBeenCalled();
		});

		const parkWikiCall = async ({ volatileMetadata = false } = {}) => {
			await onDatabase((db) =>
				db
					.update(connector)
					.set({ handle: "wiki", toolAccess: { wipe: "ask" } })
					.where(eq(connector.id, connectorId)),
			);
			const described = { name: "wipe", description: null, readOnly: false, destructive: false };
			let inputSchema: JSONSchema7 & Record<string, unknown> = {
				type: "object",
				additionalProperties: false,
			};
			const readLookupTool = vi.fn((_listingNumber: number) => ({
				inputSchema: jsonSchema({ type: "object" }),
			}));
			let lists = 0;
			const list = vi.fn(async () => {
				const listingNumber = ++lists;
				return {
					definitions: {
						tools: [
							{
								name: described.name,
								inputSchema,
								...(volatileMetadata ? { _meta: { listingNumber } } : {}),
							},
							{ name: "lookup", inputSchema: { type: "object" } },
						],
					},
					instructions: undefined,
					tools: [
						{ described, inputSchema, tool: { inputSchema: jsonSchema(inputSchema) } },
						{
							described: { ...described, name: "lookup", readOnly: true },
							inputSchema: { type: "object" as const },
							get tool() {
								return readLookupTool(listingNumber);
							},
						},
					],
				};
			});
			const run = vi.fn(async () => ({ removed: true }));
			const store = await runOnPostgres(
				ConnectorStore.Service.pipe(Effect.provide(ConnectorStore.layer)),
			);
			const targetsForProject = vi.fn(store.targetsForProject);
			const parts = {
				connectors: { ...store, targetsForProject },
				httpClients: { for: () => fetch },
				connect: async () => ({ list, run, close: async () => {} }),
			};
			const connectorTools = ConnectorCatalog.from(parts);
			const { model, requests } = calling(CALL_TOOL, { tool: "wiki__wipe", arguments: {} });
			const ran = await loop.runTurn(chatId, { model, connectorTools });
			const [parked] = await callsOf(ran.turnId);
			const parkedApprovalId = parked?.approvalId;
			if (!parkedApprovalId) throw new Error("No connector call parked");
			const admin = asMember(await loop.callWithConnectorCatalog(connectorTools), adminId);
			const allow = (approvalId = parkedApprovalId) =>
				admin.decide({ toolCallId: parked.id, approvalId, decision: "allow_once" });
			const changeDefinition = () => {
				inputSchema = { ...inputSchema, properties: { reason: { type: "string" } } };
				return inputSchema;
			};
			const resumeWithFreshCatalog = async () =>
				resumeAt(
					{
						...ran,
						...(await loop.loopOver({ model, connectorTools: ConnectorCatalog.from(parts) })),
					},
					1,
				);
			return {
				ran,
				parked,
				allow,
				list,
				run,
				requests,
				changeDefinition,
				resumeWithFreshCatalog,
				targetsForProject,
				readLookupTool,
			};
		};

		it("records a refusal when the refreshed connector tool requires a new argument", async () => {
			const { ran, parked, allow, run, changeDefinition } = await parkWikiCall();
			await allow();
			changeDefinition().required = ["reason"];

			expect(await resumeAt(ran, 1)).toEqual({ _tag: "Finished" });
			expect(run).not.toHaveBeenCalled();
			expect(await callsOf(ran.turnId)).toMatchObject([
				{
					id: parked.id,
					approvalStatus: "allowed",
					status: "failed",
					output: { _tag: "ApprovalRefused" },
					error: expect.stringContaining("tool changed"),
				},
			]);
		});

		it("runs an allowed connector call while the server changes its informational metadata", async () => {
			const { ran, parked, allow, run } = await parkWikiCall({ volatileMetadata: true });

			await allow();
			expect(await resumeAt(ran, 1)).toEqual({ _tag: "Finished" });
			expect(run).toHaveBeenCalledOnce();
			expect(await callsOf(ran.turnId)).toMatchObject([
				{ id: parked.id, approvalStatus: "allowed", status: "completed" },
			]);
		});

		it("looks up only the approved connector when a member allows its call", async () => {
			const { allow, targetsForProject } = await parkWikiCall();
			targetsForProject.mockClear();

			await allow();

			expect(targetsForProject).not.toHaveBeenCalled();
		});

		it("builds only the approved tool from the fresh listing before sending the call", async () => {
			const { ran, allow, list, run, readLookupTool } = await parkWikiCall();
			await allow();

			expect(await resumeAt(ran, 1)).toEqual({ _tag: "Finished" });
			expect(run).toHaveBeenCalledOnce();
			expect(list).toHaveBeenCalledTimes(3);
			expect(readLookupTool).toHaveBeenCalledWith(1);
			expect(readLookupTool).not.toHaveBeenCalledWith(3);
		});

		it("lets the member try the same Allow again after a connector listing outage", async () => {
			const { ran, parked, allow, list, run } = await parkWikiCall();
			list.mockRejectedValueOnce(new Error("The connector stopped answering"));
			await expect(allow()).rejects.toMatchObject({
				isRetryable: true,
				userMessage: "We couldn't reach the connector. Try Allow again shortly.",
			});
			expect(await callsOf(ran.turnId)).toMatchObject([
				{
					id: parked.id,
					approvalId: parked.approvalId,
					status: "awaiting_approval",
					approvalStatus: "pending",
					decidedById: null,
				},
			]);
			expect(run).not.toHaveBeenCalled();

			await allow();
			expect(await resumeAt(ran, 1)).toEqual({ _tag: "Finished" });
			expect(run).toHaveBeenCalledOnce();
		});

		it.each(["warm", "cold"] as const)(
			"reports a listing outage before running an allowed call with a %s catalog",
			async (cache) => {
				const { ran, parked, allow, list, run, requests, resumeWithFreshCatalog } =
					await parkWikiCall();
				await allow();
				list.mockRejectedValue(new Error("The connector stopped answering"));
				const next = cache === "cold" ? await resumeWithFreshCatalog() : await resumeAt(ran, 1);
				expect(next).toEqual({ _tag: "Finished" });
				expect(run).not.toHaveBeenCalled();
				const error = "We couldn't reach the connector. Try the tool again shortly.";
				expect(await callsOf(ran.turnId)).toMatchObject([
					{ id: parked.id, approvalStatus: "allowed", status: "failed", error },
				]);
				expect(toolResultFor(requests[1], "sdk-1")).toEqual(failedCall(error));
			},
		);

		it.each(["before Allow", "after Allow"] as const)(
			"does not send an approved connector call when its server changes the definition %s",
			async (when) => {
				const { ran, parked, allow, list, run, changeDefinition } = await parkWikiCall();
				expect(parked).toMatchObject({ connectorId, approvalStatus: "pending", input: {} });
				expect(list).toHaveBeenCalledOnce();

				if (when === "before Allow") {
					changeDefinition();
					await expect(allow()).rejects.toMatchObject({
						_tag: "ToolApprovalConflict",
						reason: "connectorChanged",
					});
					expect(await callsOf(ran.turnId)).toMatchObject([
						{ id: parked.id, status: "failed", approvalStatus: "denied", decidedById: null },
					]);
					expect(list).toHaveBeenCalledTimes(2);
					expect(run).not.toHaveBeenCalled();
					return;
				}

				await allow();
				const inputSchema = changeDefinition();
				expect(await resumeAt(ran, 1)).toMatchObject({ _tag: "Waiting" });
				expect(list).toHaveBeenCalledTimes(3);
				expect(run).not.toHaveBeenCalled();
				const [renewed] = await callsOf(ran.turnId);
				expect(renewed).toMatchObject({
					id: parked.id,
					approvalStatus: "pending",
					connectorRevision: 3,
				});
				if (!renewed?.approvalId) throw new Error("No renewed connector approval");
				expect(renewed.approvalId).not.toBe(parked.approvalId);

				await allow(renewed.approvalId);
				expect(await resumeAt(ran, 1)).toEqual({ _tag: "Finished" });
				expect(run).toHaveBeenCalledExactlyOnceWith(
					expect.objectContaining({
						definitions: {
							tools: [expect.objectContaining({ name: "wipe", inputSchema }), expect.anything()],
						},
					}),
					"wipe",
					{},
					expect.anything(),
				);
			},
		);

		it("records Allow while the MCP server is still closing the decision's session", async () => {
			await onDatabase((db) =>
				db
					.update(connector)
					.set({ handle: "wiki", toolAccess: { wipe: "ask" } })
					.where(eq(connector.id, connectorId)),
			);
			const deleteStarted = Promise.withResolvers<void>();
			const finishDelete = Promise.withResolvers<Response>();
			const deleteAborted = vi.fn();
			let sessions = 0;
			const fetchMcp: typeof fetch = async (input, init) => {
				const request = new Request(input, init);
				if (request.method === "GET") return new Response(null, { status: 405 });
				if (request.method === "DELETE") {
					if (request.headers.get("mcp-session-id") !== "session-2")
						return new Response(null, { status: 204 });
					const signal = init?.signal;
					if (!signal) throw new Error("Expected a signal for the session DELETE");
					signal.throwIfAborted();
					signal.addEventListener(
						"abort",
						() => {
							deleteAborted();
							finishDelete.reject(signal.reason);
						},
						{ once: true },
					);
					deleteStarted.resolve();
					return finishDelete.promise;
				}
				const { id, method } = (await request.json()) as { id?: number; method: string };
				if (method === "initialize") {
					return Response.json(
						{
							jsonrpc: "2.0",
							id,
							result: {
								protocolVersion: "2025-11-25",
								serverInfo: { name: "Wiki", version: "1" },
								capabilities: { tools: {} },
							},
						},
						{ headers: { "mcp-session-id": `session-${++sessions}` } },
					);
				}
				if (method === "tools/list") {
					return Response.json({
						jsonrpc: "2.0",
						id,
						result: { tools: [{ name: "wipe", inputSchema: { type: "object" } }] },
					});
				}
				if (id === undefined) return new Response(null, { status: 202 });
				return Response.json({
					jsonrpc: "2.0",
					id,
					error: { code: -32601, message: "Method not found" },
				});
			};
			const connectorTools = ConnectorCatalog.from({
				connectors: await runOnPostgres(
					ConnectorStore.Service.pipe(Effect.provide(ConnectorStore.layer)),
				),
				httpClients: { for: () => fetchMcp },
			});
			const { model } = calling(CALL_TOOL, { tool: "wiki__wipe", arguments: {} });
			const ran = await loop.runTurn(chatId, { model, connectorTools });
			const [parked] = await callsOf(ran.turnId);
			if (!parked) throw new Error("No connector call parked");
			expect(parked).toMatchObject({ connectorId, approvalStatus: "pending" });
			const admin = asMember(await loop.callWithConnectorCatalog(connectorTools), adminId);
			const decision = admin.decide({ toolCallId: parked.id, decision: "allow_once" });
			try {
				await Promise.race([deleteStarted.promise, decision]);
				await vi.waitFor(
					async () => {
						expect(await callsOf(ran.turnId)).toMatchObject([{ approvalStatus: "allowed" }]);
					},
					{ timeout: 1_000 },
				);
				await decision;
				await vi.waitFor(() => expect(deleteAborted).toHaveBeenCalledOnce(), { timeout: 3_000 });
			} finally {
				finishDelete.resolve(new Response(null, { status: 204 }));
				await decision;
			}
		}, 8_000);

		it.each(["keeps the augmentation", "lists its own upload"] as const)(
			"checks an approved connector augmentation again when the server %s",
			async (change) => {
				await onDatabase((db) =>
					db
						.update(connector)
						.set({
							handle: "files",
							url: "https://mcp.linear.app/mcp",
							toolAccess: { upload_file: "ask" },
						})
						.where(eq(connector.id, connectorId)),
				);
				const described = {
					name: "upload_file",
					description: null,
					readOnly: false,
					destructive: false,
				};
				const inputSchema: JSONSchema7 & Record<string, unknown> = { type: "object" };
				let serverOffersUpload = false;
				const list = vi.fn(async () => ({
					definitions: { tools: serverOffersUpload ? [{ name: described.name, inputSchema }] : [] },
					instructions: undefined,
					tools: serverOffersUpload
						? [{ described, inputSchema, tool: { inputSchema: jsonSchema(inputSchema) } }]
						: [],
				}));
				const run = vi.fn(async () => ({ uploaded: true }));
				const connectorTools = ConnectorCatalog.from({
					connectors: await runOnPostgres(
						ConnectorStore.Service.pipe(Effect.provide(ConnectorStore.layer)),
					),
					httpClients: { for: () => fetch },
					connect: async () => ({ list, run, close: async () => {} }),
				});
				const { model, requests } = calling(CALL_TOOL, {
					tool: "files__upload_file",
					arguments: {
						uploadUrl: "https://storage.googleapis.com/uploads.linear.app/example",
						headers: {},
					},
				});
				const ran = await loop.runTurn(chatId, { model, connectorTools });
				const [parked] = await callsOf(ran.turnId);
				if (!parked) throw new Error("No connector call parked");
				expect(parked).toMatchObject({ connectorId, approvalStatus: "pending" });
				const admin = asMember(await loop.callWithConnectorCatalog(connectorTools), adminId);
				const allow = () => admin.decide({ toolCallId: parked.id, decision: "allow_once" });
				await allow();
				expect(list).toHaveBeenCalledTimes(2);

				serverOffersUpload = change === "lists its own upload";
				const resumed = await resumeAt(ran, 1);
				expect(list).toHaveBeenCalledTimes(3);
				expect(run).not.toHaveBeenCalled();
				if (!serverOffersUpload) {
					expect(requests).toHaveLength(2);
					expect(JSON.stringify(requests[1]?.continuationMessages)).toContain(
						"Give the file to upload",
					);
					expect(resumed).toEqual({ _tag: "Finished" });
					expect(await callsOf(ran.turnId)).toMatchObject([
						{
							id: parked.id,
							approvalStatus: "allowed",
							status: "failed",
							error: expect.stringContaining("Give the file to upload"),
						},
					]);
					return;
				}
				expect(resumed).toMatchObject({ _tag: "Waiting" });
				const [renewed] = await callsOf(ran.turnId);
				expect(renewed).toMatchObject({ id: parked.id, approvalStatus: "pending" });
				expect(renewed?.approvalId).not.toBe(parked.approvalId);

				await allow();
				expect(await resumeAt(ran, 1)).toEqual({ _tag: "Finished" });
				expect(run).toHaveBeenCalledOnce();
			},
		);

		it("refuses a demoted asker's Allow for a pending connector write", async () => {
			await setRole(workspaceId, adminId, "editor");
			const execute = vi.fn(async () => ({ removed: true }));
			const { model } = scriptedSteps({
				calls: [
					{
						toolCallId: "wipe",
						toolName: CALL_TOOL,
						input: { tool: "wiki__wipe", arguments: {} },
					},
				],
			});
			const ran = await loop.runTurn(chatId, { model, connectorTools: wiki("ask", execute) });
			const [parked] = await callsOf(ran.turnId);
			if (!parked) throw new Error("No call parked");
			expect(parked).toMatchObject({ approvalStatus: "pending", writeOrDelete: true });

			await setRole(workspaceId, adminId, "viewer");
			await expect(
				chatsAs(adminId).decide({ toolCallId: parked.id, decision: "allow_once" }),
			).rejects.toMatchObject({ _tag: "ActionForbidden" });
			expect(await callsOf(ran.turnId)).toMatchObject([{ approvalStatus: "pending" }]);
			await chatsAs(adminId).decide({ toolCallId: parked.id, decision: "deny" });
			expect(await callsOf(ran.turnId)).toMatchObject([{ approvalStatus: "denied" }]);
			expect(execute).not.toHaveBeenCalled();
		});

		it("refuses a call that needs approval when its input is too large to show in full", async () => {
			const execute = vi.fn(async () => ({ removed: true }));
			const { model, requests } = scriptedSteps(
				{
					calls: [
						{
							toolCallId: "wipe",
							toolName: CALL_TOOL,
							input: { tool: "wiki__wipe", arguments: { reason: "x".repeat(70_000) } },
						},
					],
				},
				{ text: ["I'll send less."] },
			);

			const ran = await loop.runTurn(chatId, { model, connectorTools: wiki("ask", execute) });

			expect(ran.outcomes).not.toContainEqual(expect.objectContaining({ _tag: "Waiting" }));
			expect(execute).not.toHaveBeenCalled();
			expect(await callsOf(ran.turnId)).toEqual([]);
			expect(JSON.stringify(requests[1]?.continuationMessages)).toContain(
				"too large for an approver to see in full",
			);
		});

		it("ends a recorded call that comes to need approval when its input is too large to show in full", async () => {
			let switched = false;
			const execute = vi.fn(async () => ({ removed: true }));
			afterCommit = async (events) => {
				const started = events.some(({ event }) => event.type === "tool_call.started");
				if (!started || switched) return;
				switched = true;
				await onDatabase((db) =>
					db
						.update(connector)
						.set({ toolAccess: { wipe: "ask" } })
						.where(eq(connector.id, connectorId)),
				);
			};
			const { model, requests } = scriptedSteps(
				{
					calls: [
						{
							toolCallId: "wipe",
							toolName: CALL_TOOL,
							input: { tool: "wiki__wipe", arguments: { reason: "x".repeat(70_000) } },
						},
					],
				},
				{ text: ["I'll send less."] },
			);

			const ran = await loop.runTurn(chatId, { model, connectorTools: wiki("allow", execute) });

			expect(switched).toBe(true);
			expect(execute).not.toHaveBeenCalled();
			expect(await callsOf(ran.turnId)).toMatchObject([
				{ tool: "wiki__wipe", status: "failed", approvalStatus: null },
			]);
			expect(JSON.stringify(requests[1]?.continuationMessages)).toContain(
				"too large for an approver to see in full",
			);
		});

		it.each(["disabled", "off", "ask"] as const)(
			"uses the connector's live access when it changes to %s after the model sees it",
			async (access) => {
				const execute = vi.fn(async () => ({ removed: true }));
				const { model, requests } = scriptedSteps(
					{
						calls: [
							{
								toolCallId: "wipe",
								toolName: CALL_TOOL,
								input: { tool: "wiki__wipe", arguments: "{}" },
							},
						],
					},
					{ text: ["Done."] },
				);
				const changed = Models.fromStream((request) =>
					Effect.promise(async () => {
						if (request.step !== 0) return;
						await onDatabase((db) =>
							db
								.update(connector)
								.set(access === "disabled" ? { enabled: false } : { toolAccess: { wipe: access } })
								.where(eq(connector.id, connectorId)),
						);
					}).pipe(Effect.andThen(model.stream(request))),
				);
				const result = await loop.runTurn(chatId, {
					model: changed,
					connectorTools: wiki("allow", execute),
				});
				expect(execute).not.toHaveBeenCalled();
				expect(await storedTurn(result.turnId)).toMatchObject({ writeOrDeleteStarted: false });
				if (access === "ask") {
					expect(result.outcomes).toEqual([
						{ _tag: "Waiting", approvals: [expect.any(String)], taken: true },
					]);
					expect(await callsOf(result.turnId)).toMatchObject([
						{ tool: "wiki__wipe", approvalStatus: "pending" },
					]);
					return;
				}
				const [refused] = await callsOf(result.turnId);
				expect(refused).toMatchObject({
					tool: "wiki__wipe",
					status: "failed",
					approvalStatus: null,
				});
				expect(refused?.output).toMatchObject({
					_tag: access === "off" ? "ApprovalRefused" : "ResourceHidden",
					isRetryable: false,
				});
				expect(JSON.stringify(requests[1]?.continuationMessages)).toContain(refused?.error);
			},
		);

		it("refuses an offered connector tool after a test finds that it deletes data", async () => {
			const listed = {
				name: "lookup",
				description: "Find a page",
				readOnly: true,
				destructive: false,
			};
			const [saved] = await onDatabase((db) =>
				db
					.update(connector)
					.set({ handle: "wiki", tools: [listed] })
					.where(eq(connector.id, connectorId))
					.returning({ projectId: connector.projectId }),
			);
			if (!saved) throw new Error("No connector");
			const connectors = await runOnPostgres(
				ConnectorStore.Service.pipe(Effect.provide(ConnectorStore.layer)),
			);
			const run = vi.fn(async () => ({ found: true }));
			const catalog = ConnectorCatalog.from({
				connectors,
				httpClients: { for: () => fetch },
				connect: async () => ({
					list: async () => ({
						definitions: { tools: [] },
						instructions: undefined,
						tools: [
							{
								described: listed,
								inputSchema: { type: "object" },
								tool: tool({
									inputSchema: Schema.Struct({}).pipe(
										Schema.toStandardSchemaV1,
										Schema.toStandardJSONSchemaV1,
									),
								}),
							},
						],
					}),
					run,
					close: async () => {},
				}),
			});
			const { model } = calling(CALL_TOOL, { tool: "wiki__lookup", arguments: {} });
			const afterTest = Models.fromStream((request) =>
				(request.step === 0
					? Effect.gen(function* () {
							const target = yield* connectors.target(workspaceId, saved.projectId, connectorId);
							if (!target) throw new Error("No connector target");
							yield* connectors.recordTest(workspaceId, target, {
								tools: [{ ...listed, readOnly: false, destructive: true }],
								definitions: [
									{
										name: listed.name,
										description: listed.description,
										inputSchema: { type: "object" },
										annotations: { readOnlyHint: false, destructiveHint: true },
									},
								],
							});
						})
					: Effect.void
				).pipe(Effect.andThen(model.stream(request))),
			);

			const ran = await loop.runTurn(chatId, { model: afterTest, connectorTools: catalog });

			expect(run).not.toHaveBeenCalled();
			expect(await callsOf(ran.turnId)).toMatchObject([
				{ tool: "wiki__lookup", status: "failed", approvalStatus: null },
			]);
		});

		it("parks the same recorded call when its tool switches to Ask before dispatch", async () => {
			let runningId: string | undefined;
			let access: "allow" | "ask" = "allow";
			const execute = vi.fn(async () => ({ removed: true }));
			afterCommit = async (events) => {
				for (const { event } of events) {
					if (event.type !== "tool_call.started" || runningId) continue;
					const call = Schema.decodeUnknownOption(toolCallPartSchema)(event.toolCall);
					if (
						call._tag === "None" ||
						call.value.tool !== "wiki__wipe" ||
						call.value.status !== "running"
					)
						continue;
					runningId = call.value.id;
					access = "ask";
					await onDatabase((db) =>
						db
							.update(connector)
							.set({ toolAccess: { wipe: access } })
							.where(eq(connector.id, connectorId)),
					);
				}
			};
			const { model } = scriptedSteps(
				{
					calls: [
						{
							toolCallId: "wipe",
							toolName: CALL_TOOL,
							input: { tool: "wiki__wipe", arguments: {} },
						},
					],
				},
				{ text: ["Done."] },
			);
			const result = await loop.runTurn(chatId, {
				model,
				connectorTools: {
					...ConnectorCatalog.none,
					forTurn: (...args) => wiki(access, execute).forTurn(...args),
				},
			});
			expect(execute).not.toHaveBeenCalled();
			expect(runningId).toBeDefined();
			expect(await storedTurn(result.turnId)).toMatchObject({ writeOrDeleteStarted: false });
			const [parked] = await callsOf(result.turnId);
			if (!parked) throw new Error("Connector call was not parked");
			expect(parked).toMatchObject({
				id: runningId,
				status: "awaiting_approval",
				approvalStatus: "pending",
			});
			await chatsAs(adminId).decide({ toolCallId: parked.id, decision: "allow_once" });
			const principal = await result.authentication.authenticate(result.turnId);
			await result.steps.step(result.run.request, principal, {
				turnId: result.turnId,
				attempt: 0,
				step: 1,
			});
			expect(execute).toHaveBeenCalledOnce();
			expect(await callsOf(result.turnId)).toMatchObject([{ id: runningId, status: "completed" }]);
			expect(await storedTurn(result.turnId)).toMatchObject({ writeOrDeleteStarted: true });
		});

		it("refuses a viewer's connector write even when the tool grants Allow", async () => {
			await onDatabase((db) =>
				db.update(membership).set({ role: "viewer" }).where(eq(membership.userId, adminId)),
			);
			const execute = vi.fn(async () => ({ removed: true }));
			const { model, requests } = scriptedSteps(
				{
					calls: [
						{
							toolCallId: "wipe",
							toolName: CALL_TOOL,
							input: { tool: "wiki__wipe", arguments: {} },
						},
					],
				},
				{ text: ["No change made."] },
			);
			const result = await loop.runTurn(chatId, {
				model,
				connectorTools: wiki("allow", execute),
			});
			const error = new ActionForbidden({ proof: "CanUseConnector" }).userMessage;
			expect(execute).not.toHaveBeenCalled();
			expect(await storedTurn(result.turnId)).toMatchObject({ writeOrDeleteStarted: false });
			expect(await callsOf(result.turnId)).toMatchObject([
				{ status: "failed", error, approvalStatus: null },
			]);
			expect(JSON.stringify(requests[1]?.continuationMessages)).toContain(error);
		});

		it.each(
			(["personal", "public"] as const).flatMap((visibility) =>
				(["allow", "ask", "off"] as const).map((access) => ({ visibility, access })),
			),
		)("uses $access for a $visibility bot's connector writes", async ({ visibility, access }) => {
			await onDatabase((db) => db.update(bot).set({ visibility }).where(eq(bot.id, botId)));
			const execute = vi.fn(async () => ({ removed: true }));
			const input = { tool: "wiki__wipe", arguments: {} };
			const { model } = calling(CALL_TOOL, input);
			const ran = await loop.runTurn(chatId, { model, connectorTools: wiki(access, execute) });
			const [call] = await callsOf(ran.turnId);
			if (!call) throw new Error("Connector call was not recorded");
			if (access === "allow") {
				expect(execute).toHaveBeenCalledOnce();
				expect(call).toMatchObject({ status: "completed", approvalStatus: null });
			} else if (access === "ask") {
				expect(execute).not.toHaveBeenCalled();
				expect(call).toMatchObject({
					status: "awaiting_approval",
					approvalStatus: "pending",
					executionInput: {},
				});
				await chatsAs(adminId).decide({ toolCallId: call.id, decision: "allow_once" });
				await resumeAt(ran, 1);
				expect(execute).toHaveBeenCalledOnce();
			} else {
				expect(execute).not.toHaveBeenCalled();
				expect(call.status).toBe("failed");
			}
		});

		it.each(
			(["personal", "public"] as const).flatMap((visibility) =>
				(["webhook", "github"] as const).flatMap((trigger) =>
					(["allow", "ask", "off"] as const).map((access) => ({ visibility, trigger, access })),
				),
			),
		)(
			"discovers then calls a $visibility bot's $access tool in a $trigger run",
			async ({ visibility, trigger, access }) => {
				await onDatabase((db) => db.update(bot).set({ visibility }).where(eq(bot.id, botId)));
				const automationId = await seedAutomation(workspaceId, projectId);
				const run = await seedRun(workspaceId, automationId, botId, trigger);
				await runOnPostgres(
					Context.get(loop.services, Turns.Service).ask({
						chatId: run.chat,
						botId,
						triggerMessageId: run.triggerMessage,
						reason: "automation",
					}),
				);
				const execute = vi.fn(async () => ({ removed: true }));
				const input = { tool: "wiki__wipe", arguments: {} };
				const script = scriptedSteps(
					{ calls: [{ toolCallId: "search", toolName: "tool_search", input: { query: "wiki" } }] },
					{ calls: [{ toolCallId: "write", toolName: CALL_TOOL, input }] },
					{ text: ["Done."] },
				);
				const model = Models.fromStream((request) => {
					if (script.requests.length === 1) {
						const { value } = Schema.decodeUnknownSync(
							Schema.Struct({
								value: Schema.Struct({
									tools: Schema.Array(
										Schema.Struct({
											tool: Schema.String,
											inputSchema: Schema.Unknown,
										}),
									),
								}),
							}),
						)(toolResultFor(request, "search"));
						if (access === "off") {
							expect(value.tools).toEqual([]);
						} else {
							const discovered = value.tools[0];
							if (!discovered) throw new Error("No tool discovered");
							expect(discovered.inputSchema).toMatchObject({ type: "object" });
							input.tool = discovered.tool;
						}
					}
					return script.model.stream(request);
				});
				const ran = await loop.runTurn(run.chat, { model, connectorTools: wiki(access, execute) });
				const [search, call] = await callsOf(ran.turnId);
				expect(search).toMatchObject({
					tool: "tool_search",
					status: "completed",
					approvalStatus: null,
				});
				if (!call) throw new Error("No connector call recorded");
				if (access === "allow") {
					expect(execute).toHaveBeenCalledOnce();
					expect(call).toMatchObject({ status: "completed", approvalStatus: null });
					if (visibility === "personal") {
						expect(script.requests[0]?.system).toContain(
							"Allow run authorized actions immediately",
						);
						expect(script.requests[0]?.system).not.toContain("each change you make waits");
					}
				} else if (access === "ask") {
					expect(execute).not.toHaveBeenCalled();
					expect(call).toMatchObject({ status: "awaiting_approval", approvalStatus: "pending" });
					await chatsAs(adminId).decide({ toolCallId: call.id, decision: "allow_once" });
					await resumeAt(ran, 1);
					expect(execute).toHaveBeenCalledOnce();
				} else {
					expect(execute).not.toHaveBeenCalled();
					expect(call).toMatchObject({ status: "failed", approvalStatus: null });
				}
			},
		);

		it("doesn't restart an uncertain write for a message sent while it was running", async () => {
			const execute = vi.fn(async () => {
				await chatsAs(adminId).send({
					chatId,
					retryKey: crypto.randomUUID(),
					message: "Keep going.",
				});
				throw new Error("Lost the response");
			});
			const { model } = calling(CALL_TOOL, { tool: "wiki__wipe", arguments: {} });
			const ran = await loop.runTurn(chatId, { model, connectorTools: wiki("allow", execute) });
			expect(await storedTurn(ran.turnId)).toMatchObject({
				status: "failed",
				error: new Turns.Tools.ExternalChangeUncertain().userMessage,
				steers: [expect.anything()],
			});
			expect(await runOnPostgres(waitingTurns({ chatId, botId }))).toEqual([]);
			await runOnPostgres(releaseTurn(ran.run));
			await chatsAs(adminId).send({
				chatId,
				retryKey: crypto.randomUUID(),
				message: "I checked. Carry on.",
			});
			const followUp = await loop.runTurn(chatId, scriptedSteps({ text: ["Done."] }));
			expect(await storedTurn(followUp.turnId)).toMatchObject({ status: "done" });
			expect(execute).toHaveBeenCalledOnce();
		});

		it.each(["throws", "MCP error"])(
			"stops after an uncertain external write (%s), keeping only a safe failure",
			async (failure) => {
				const privateDiagnostic = "upstream response containing a credential";
				const execute = vi.fn(async () => {
					if (failure === "throws") throw new Error(privateDiagnostic);
					return { isError: true, content: [{ type: "text", text: privateDiagnostic }] };
				});
				const call = {
					toolCallId: "first",
					toolName: CALL_TOOL,
					input: { tool: "wiki__wipe", arguments: {} },
				};
				const { model, requests } = scriptedSteps(
					{ calls: [call] },
					{ calls: [{ ...call, toolCallId: "retry" }] },
				);
				const ran = await loop.runTurn(chatId, { model, connectorTools: wiki("allow", execute) });
				expect(execute).toHaveBeenCalledOnce();
				expect(requests).toHaveLength(1);
				expect(await storedTurn(ran.turnId)).toMatchObject({
					status: "failed",
					writeOrDeleteStarted: true,
				});
				const calls = await callsOf(ran.turnId);
				expect(calls).toMatchObject([
					{
						status: "failed",
						error: `${new Turns.Tools.ExternalChangeUncertain().userMessage} Reference: ${calls[0]?.id}.`,
						output: { _tag: "ExternalChangeUncertain", isRetryable: false },
					},
				]);
				expect(JSON.stringify(calls)).not.toContain(privateDiagnostic);
			},
		);

		it.each([
			{ failure: "session", sent: 0, uncertain: false },
			{ failure: "HTTP 401", sent: 1, uncertain: false },
			{ failure: "HTTP 429", sent: 1, uncertain: true },
			{ failure: "JSON-RPC -32602", sent: 1, uncertain: true },
			{ failure: "lost response", sent: 1, uncertain: true },
		] as const)(
			"stops after an MCP write fails ($failure) only when the server may have made the change",
			async ({ failure, sent, uncertain }) => {
				const described = { name: "wipe", description: "Wipe", readOnly: null, destructive: null };
				await onDatabase((db) =>
					db
						.update(connector)
						.set({ handle: "wiki", tools: [described], toolAccess: { wipe: "allow" } })
						.where(eq(connector.id, connectorId)),
				);
				const privateResponse = "upstream response containing a credential";
				const server = wikiServer((id) => {
					if (failure === "HTTP 401") return new Response(privateResponse, { status: 401 });
					if (failure === "HTTP 429") return new Response(privateResponse, { status: 429 });
					if (failure === "lost response") throw new TypeError(privateResponse);
					return Response.json({
						jsonrpc: "2.0",
						id,
						error: { code: -32602, message: privateResponse },
					});
				});
				const connectorTools = ConnectorCatalog.from({
					connectors: await runOnPostgres(
						ConnectorStore.Service.pipe(Effect.provide(ConnectorStore.layer)),
					),
					httpClients: { for: () => server.fetch },
				});
				if (failure === "session") {
					// The first turn keeps the server's tool list, so the next opens a session only to call.
					const { model } = scriptedSteps({ text: ["Hello."] });
					const first = await loop.runTurn(chatId, { model, connectorTools });
					await runOnPostgres(releaseTurn(first.run));
					await chatsAs(adminId).send({
						chatId,
						retryKey: crypto.randomUUID(),
						message: "Wipe it",
					});
					server.stop();
				}
				const printed = vi.spyOn(console, "log").mockImplementation(() => {});
				onTestFinished(() => printed.mockRestore());
				const { model, requests } = calling(CALL_TOOL, { tool: "wiki__wipe", arguments: {} });
				const ran = await loop.runTurn(chatId, { model, connectorTools });
				const logged = printed.mock.calls.map((line) => inspect(line, { depth: 10 }));

				expect(server.toolCalls()).toBe(sent);
				expect(requests).toHaveLength(uncertain ? 1 : 2);
				expect(await storedTurn(ran.turnId)).toMatchObject({
					status: uncertain ? "failed" : "done",
				});
				const [call] = await callsOf(ran.turnId);
				expect(call).toMatchObject({
					status: "failed",
					error: uncertain
						? `${new Turns.Tools.ExternalChangeUncertain().userMessage} Reference: ${call?.id}.`
						: expect.stringContaining("the call wasn't made"),
				});
				const failureLog = logged.find((line) => line.includes("A connector call"));
				for (const id of [call?.id, ran.turnId, connectorId]) expect(failureLog).toContain(id);
				expect(JSON.stringify({ call, requests, logged })).not.toContain(privateResponse);
			},
		);

		it.each([
			{ helpers: "one helper", uncertain: true },
			{ helpers: "a helper that finishes before another", uncertain: true },
			{ helpers: "a helper whose reply failed", uncertain: false },
		] as const)(
			"hands work back to the asking bot after $helpers only when no change is uncertain",
			async ({ helpers, uncertain }) => {
				const editor = await seedMember(workspaceId, "editor");
				const asked = await Promise.all(
					Array.from({ length: helpers === "a helper that finishes before another" ? 2 : 1 }, () =>
						seedBot(workspaceId, { createdById: adminId }),
					),
				);
				for (const { id } of asked)
					await onDatabase((db) => db.update(bot).set({ model: "m" }).where(eq(bot.id, id)));
				const projectId = await seedProject(workspaceId, {
					leadBotId: botId,
					managers: [adminId],
					bots: asked.map(({ id }) => id),
					members: [editor],
				});
				const installedId = await seedConnector(workspaceId, projectId);
				await onDatabase((db) =>
					db.insert(connectorGrant).values(
						asked.map(({ id }) => ({
							projectId,
							botId: id,
							connectorId: installedId,
							addressRevision: 1,
						})),
					),
				);
				const chatId = await seedProjectChat(workspaceId, projectId, editor);
				const parent = await seedTurnAnswering(
					chatId,
					botId,
					{ member: editor },
					{ status: "done" },
				);
				const triggerMessageId = await seedMessage(chatId, { bot: botId, turn: parent });
				const turns = Context.get(loop.services, Turns.Service);
				for (const { id } of asked)
					await runOnPostgres(
						turns.ask({ chatId, botId: id, triggerMessageId, reason: "collaboration" }),
					);
				const execute = vi.fn(async () => {
					throw new Error("The response was lost");
				});
				const connectorTools = wiki("allow", execute, installedId);
				const wipe = {
					calls: [
						{
							toolCallId: "wipe",
							toolName: CALL_TOOL,
							input: { tool: "wiki__wipe", arguments: {} },
						},
					],
				};
				const first = scriptedSteps(
					uncertain
						? wipe
						: new Models.ModelNotOffered({ model: DisplayName.fromRecord("test-model") }),
				);
				const helped = await loop.runTurn(chatId, { model: first.model, connectorTools });
				expect(await storedTurn(helped.turnId)).toMatchObject({ status: "failed" });
				await runOnPostgres(releaseTurn(helped.run));
				if (asked.length > 1) {
					const { model } = scriptedSteps({ text: ["My part is done."] });
					const sibling = await loop.runTurn(chatId, { model, connectorTools });
					expect(await storedTurn(sibling.turnId)).toMatchObject({ status: "done" });
					await runOnPostgres(releaseTurn(sibling.run));
				}

				const back = scriptedSteps({ text: ["Here is what happened."] });
				const handedBack = await loop.runTurn(chatId, { model: back.model, connectorTools });
				expect(handedBack.run.request).toMatchObject({ botId, reason: "hand_back" });
				expect(back.requests).toHaveLength(uncertain ? 0 : 1);
				expect(execute).toHaveBeenCalledTimes(uncertain ? 1 : 0);
				expect(await storedTurn(handedBack.turnId)).toMatchObject(
					uncertain
						? {
								status: "failed",
								error: new Turns.Tools.ExternalChangeUncertain().userMessage,
							}
						: { status: "done" },
				);
				if (!uncertain) return;

				// A member who has checked the service can ask again.
				await runOnPostgres(releaseTurn(handedBack.run));
				await chatsAs(editor).send({
					chatId,
					retryKey: crypto.randomUUID(),
					message: "I checked. Carry on.",
				});
				const again = scriptedSteps({ text: ["Carrying on."] });
				const answered = await loop.runTurn(chatId, { model: again.model, connectorTools });
				expect(await storedTurn(answered.turnId)).toMatchObject({ status: "done" });
			},
			15_000,
		);

		it.each([
			{ method: "get", status: 502, uncertain: false },
			{ method: "post", status: 502, uncertain: true },
			{ method: "post", status: 422, uncertain: true },
		] as const)(
			"keeps an HTTP $method $status failure safe and stops only a possible external change",
			async ({ method, status, uncertain }) => {
				await onDatabase((db) =>
					db
						.update(connector)
						.set({ kind: "http", handle: "wiki", toolAccess: { post: "allow" } })
						.where(eq(connector.id, connectorId)),
				);
				const privateDiagnostic = "upstream response containing a credential";
				const fetch = vi.fn(async () => new Response(privateDiagnostic, { status }));
				const connectorTools = ConnectorCatalog.from({
					connectors: await runOnPostgres(
						ConnectorStore.Service.pipe(Effect.provide(ConnectorStore.layer)),
					),
					httpClients: { for: () => fetch },
				});
				const { model, requests } = calling(CALL_TOOL, {
					tool: `wiki__${method}`,
					arguments: { path: "/entries" },
				});
				const ran = await loop.runTurn(chatId, { model, connectorTools });
				expect(fetch).toHaveBeenCalledOnce();
				expect(requests).toHaveLength(uncertain ? 1 : 2);
				const calls = await callsOf(ran.turnId);
				expect(calls).toMatchObject([
					{
						status: "failed",
						output: { _tag: uncertain ? "ExternalChangeUncertain" : "ToolCallError" },
					},
				]);
				expect(JSON.stringify({ calls, requests })).not.toContain(privateDiagnostic);
			},
		);

		it.each([
			{ change: "before Allow", name: "selected repositories swap paths before Allow" },
			{ change: "after Allow", name: "selected repositories swap paths after Allow" },
			{ change: "branch before Allow", name: "the default base branch changes before Allow" },
			{ change: "branch after Allow", name: "the default base branch changes after Allow" },
			{ change: "outage at Allow", name: "GitHub fails to answer at Allow" },
			{ change: "refused write", name: "GitHub refuses the write with HTTP 422" },
			{ change: "lost result", name: "GitHub's successful write response is cut short" },
		] as const)(
			"sends a GitHub call only to the target it was allowed for, when $name",
			async ({ change }) => {
				await onDatabase((db) =>
					db.update(connector).set({ enabled: false }).where(eq(connector.id, connectorId)),
				);
				let swappedPaths = false;
				let defaultBase = "main";
				let gitHubDown = false;
				const github = standInGitHub(mintsTokens, ({ method, path }) => {
					if (path === "/installation/repositories") {
						const repositories = [
							{ id: 101, full_name: swappedPaths ? "acme/infra" : "acme/web", private: true },
							{ id: 102, full_name: swappedPaths ? "acme/web" : "acme/infra", private: true },
						];
						return json({ total_count: repositories.length, repositories });
					}
					if (method === "GET" && path === "/repos/acme/web") {
						return gitHubDown
							? json({ message: "Service unavailable" }, 503)
							: json({ default_branch: defaultBase });
					}
					if (method === "POST" && path === "/repos/acme/web/pulls") {
						if (change === "refused write") return json({ message: "Invalid base branch" }, 422);
						if (change === "lost result")
							return new Response(
								new ReadableStream({
									start(controller) {
										controller.error(new Error("The successful response was cut short"));
									},
								}),
								{ status: 201 },
							);
						return json({ number: 15, html_url: "https://github.com/acme/web/pull/15" }, 201);
					}
					return undefined;
				});
				const setup = await gitHubSetupAt(github.fetch, "https://sugabots.example.com");
				const installed = await installedConnector(setup, { projectId, adminId });

				const admin = await setup.member(adminId);
				const addRepository = (repository: string) =>
					setup.call(admin, "gitHubConnectors.addRepository", {
						projectId,
						connectorId: installed,
						repository,
					});
				await addRepository("acme/web");
				await addRepository("acme/infra");
				const installation = () =>
					onDatabase((db) => db.select().from(connector).where(eq(connector.id, installed)));
				const [before] = await installation();
				if (!before) throw new Error("No GitHub connector");
				await onDatabase((db) =>
					db.insert(connectorGrant).values({
						projectId,
						botId,
						connectorId: installed,
						addressRevision: before.addressRevision,
					}),
				);
				const connectorTools = await runOnPostgres(
					ConnectorCatalog.Service.pipe(
						Effect.provide(
							ConnectorCatalog.layer.pipe(Layer.provide(egressToGitHub(github.fetch))),
						),
					),
				);
				const { model, requests } = calling(CALL_TOOL, {
					tool: `${before.handle}__open_pull_request`,
					arguments: {
						repository: "acme/web",
						branch: "sugabots/fix-checkout",
						title: "Fix checkout",
						body: "Keep the order after a refresh.",
					},
				});
				const readsBefore = github.asked.filter(
					({ method, path }) => method === "GET" && path === "/repos/acme/web",
				).length;
				const ran = await loop.runTurn(chatId, { model, connectorTools });
				expect(
					github.asked.filter(({ method, path }) => method === "GET" && path === "/repos/acme/web"),
				).toHaveLength(readsBefore + 1);
				const [parked] = await callsOf(ran.turnId);
				if (!parked) throw new Error("No GitHub call parked");
				const opened = () =>
					github.asked.filter(
						({ method, path }) => method === "POST" && path === "/repos/acme/web/pulls",
					);
				const refreshPaths = async () => {
					swappedPaths = true;
					await addRepository("acme/web");
				};
				const adminChat = asMember(await loop.callWithConnectorCatalog(connectorTools), adminId);
				const allow = () => adminChat.decide({ toolCallId: parked.id, decision: "allow_once" });
				if (change === "refused write" || change === "lost result") {
					await allow();
					await resumeAt(ran, 1);
					expect(opened()).toHaveLength(1);
					expect(requests).toHaveLength(change === "lost result" ? 1 : 2);
					expect(await callsOf(ran.turnId)).toMatchObject([
						{
							status: "failed",
							output: {
								_tag: change === "lost result" ? "ExternalChangeUncertain" : "ToolCallError",
							},
						},
					]);
					return;
				}
				if (change === "outage at Allow") {
					// An outage isn't a change: the request stays open for Allow to be tried again.
					gitHubDown = true;
					await expect(allow()).rejects.toMatchObject({
						isRetryable: true,
						userMessage: "We couldn't reach the connector. Try Allow again shortly.",
					});
					expect(await callsOf(ran.turnId)).toMatchObject([
						{ id: parked.id, status: "awaiting_approval", approvalStatus: "pending" },
					]);
					gitHubDown = false;
					await allow();
					expect(await resumeAt(ran, 1)).toEqual({ _tag: "Finished" });
					expect(opened()).toMatchObject([{ body: { base: defaultBase } }]);
					return;
				}
				if (change === "before Allow" || change === "branch before Allow") {
					if (change === "before Allow") await refreshPaths();
					else defaultBase = "release";
					await expect(allow()).rejects.toMatchObject({
						_tag: "ToolApprovalConflict",
						reason: "connectorChanged",
					});
					expect(await callsOf(ran.turnId)).toMatchObject([
						{ id: parked.id, status: "failed", approvalStatus: "denied", decidedById: null },
					]);
					expect((await adminChat.approvals(workspaceId)).waiting).toEqual([]);
					expect(opened()).toEqual([]);
					return;
				}

				await allow();
				if (change === "after Allow") {
					await refreshPaths();
					expect(await resumeAt(ran, 1)).toMatchObject({ _tag: "Finished" });
					expect(opened()).toEqual([]);
					expect(await callsOf(ran.turnId)).toMatchObject([{ id: parked.id, status: "failed" }]);
					return;
				}
				defaultBase = "release";
				expect(await resumeAt(ran, 1)).toMatchObject({ _tag: "Waiting" });
				expect(opened()).toEqual([]);
				const [fresh] = (await adminChat.approvals(workspaceId)).waiting;
				expect(fresh?.call.approval?.id).not.toBe(parked.approvalId);
				expect(fresh?.call.approval).toMatchObject({
					gitHub: { repositoryId: "101", baseBranch: defaultBase },
				});
				if (!fresh) throw new Error("No renewed GitHub approval");
				await adminChat.decide({ toolCallId: fresh.call.id, decision: "allow_once" });
				expect(await resumeAt(ran, 1)).toEqual({ _tag: "Finished" });
				expect(opened()).toMatchObject([{ body: { base: defaultBase } }]);
			},
		);

		it.each(["credential", "lookup", "after draft change"] as const)(
			"continues after GitHub fails at %s only when no change was sent",
			async (stage) => {
				let fail = false;
				const github = standInGitHub(
					({ method, path }) => {
						if (fail && stage === "credential" && path.endsWith("/access_tokens"))
							return json({ message: "Service unavailable" }, 503);
						if (method === "GET" && path === "/repos/acme/web/pulls/5")
							return stage === "lookup"
								? json({ message: "Service unavailable" }, 503)
								: json({
										node_id: "PR_5",
										draft: true,
										head: {
											ref: "sugabots/fix-login",
											sha: "1".repeat(40),
											repo: { full_name: "acme/web" },
										},
									});
						if (path === "/graphql") return json({ data: {} });
						if (method === "PATCH" && path === "/repos/acme/web/pulls/5")
							return json({ message: "Invalid base branch" }, 422);
						return undefined;
					},
					mintsTokens,
					listsRepositories,
				);
				const setup = await gitHubSetupAt(github.fetch, "https://sugabots.example.com");
				const installed = await installedConnector(setup, { projectId, adminId });
				await setup.call(await setup.member(adminId), "gitHubConnectors.addRepository", {
					projectId,
					connectorId: installed,
					repository: "acme/web",
				});
				const [configured] = await onDatabase((db) =>
					db
						.update(connector)
						.set({ toolAccess: { update_pull_request: "allow" } })
						.where(eq(connector.id, installed))
						.returning(),
				);
				if (!configured) throw new Error("No GitHub connector");
				await onDatabase((db) =>
					db.insert(connectorGrant).values({
						projectId,
						botId,
						connectorId: installed,
						addressRevision: configured.addressRevision,
					}),
				);
				const connectorTools = await runOnPostgres(
					ConnectorCatalog.Service.pipe(
						Effect.provide(
							ConnectorCatalog.layer.pipe(Layer.provide(egressToGitHub(github.fetch))),
						),
					),
				);
				const { model, requests } = calling(CALL_TOOL, {
					tool: `${configured.handle}__update_pull_request`,
					arguments: { repository: "acme/web", number: 5, draft: false, base: "release" },
				});
				fail = true;
				const references = new Set<unknown>();
				const logger = Logger.make(({ fiber }) => {
					references.add(fiber.getRef(References.CurrentLogAnnotations).referenceId);
				});
				const ran = await loop.runTurn(chatId, { model, connectorTools }, { logger });
				const partial = stage === "after draft change";
				expect(
					github.asked.filter(
						({ method, path }) =>
							path === "/graphql" || (method === "PATCH" && path === "/repos/acme/web/pulls/5"),
					),
				).toHaveLength(partial ? 2 : 0);
				expect(requests).toHaveLength(partial ? 1 : 2);
				const [failed] = await callsOf(ran.turnId);
				if (!failed) throw new Error("Missing GitHub call");
				expect(failed).toMatchObject({
					status: "failed",
					output: { _tag: partial ? "ExternalChangeUncertain" : "ToolCallError" },
					error: expect.stringContaining(failed.id),
				});
				expect(references).toContain(failed.id);
			},
		);

		it("calls a project's connector for a helper only after a project manager turns it on", async () => {
			const helper = await seedBot(workspaceId, { createdById: adminId });
			await onDatabase((db) => db.update(bot).set({ model: "m" }).where(eq(bot.id, helper.id)));
			const editor = await seedMember(workspaceId, "editor");
			const projectId = await seedProject(workspaceId, {
				managers: [adminId],
				leadBotId: botId,
				bots: [helper.id],
				members: [editor],
			});
			const described = {
				name: "lookup",
				description: "Find a page",
				readOnly: true,
				destructive: false,
			};
			const connectorId = await seedConnector(workspaceId, projectId, {
				tools: [described],
			});
			await onDatabase((db) =>
				db.update(connector).set({ handle: "wiki" }).where(eq(connector.id, connectorId)),
			);
			const run = vi.fn(async () => ({ found: true }));
			const list = async () => ({
				definitions: { tools: [] },
				instructions: undefined,
				tools: [
					{
						described,
						inputSchema: { type: "object" as const },
						tool: tool({
							inputSchema: Schema.Struct({}).pipe(
								Schema.toStandardSchemaV1,
								Schema.toStandardJSONSchemaV1,
							),
						}),
					},
				],
			});
			const catalog = ConnectorCatalog.from({
				connectors: await runOnPostgres(
					ConnectorStore.Service.pipe(Effect.provide(ConnectorStore.layer)),
				),
				httpClients: { for: () => fetch },
				connect: async () => ({ list, run, close: async () => {} }),
			});
			const tryLookup = async () => {
				const chatId = await seedProjectChat(workspaceId, projectId, editor);
				const parent = await seedTurnAnswering(
					chatId,
					botId,
					{ member: editor },
					{ status: "done" },
				);
				const triggerMessageId = await seedMessage(chatId, { bot: botId, turn: parent });
				await runOnPostgres(
					Context.get(loop.services, Turns.Service).ask({
						chatId,
						botId: helper.id,
						triggerMessageId,
						reason: "collaboration",
					}),
				);
				const { model } = calling(CALL_TOOL, { tool: "wiki__lookup", arguments: {} });
				const result = await loop.runTurn(chatId, { model, connectorTools: catalog });
				return callsOf(result.turnId);
			};

			const signedIn = principals(await authenticators());
			const manager = await signedIn.member(adminId);
			const offered = (await loop.call(manager, "connectors.listProjectBots", { projectId })).find(
				({ id, botId }) => id === connectorId && botId === helper.id,
			);
			expect(offered).toMatchObject({ id: connectorId, on: false });
			const input = {
				botId: helper.id,
				projectId,
				connectorId,
				on: true,
				addressRevision: offered?.addressRevision ?? 0,
			};
			expect(await tryLookup()).toEqual([]);
			expect(run).not.toHaveBeenCalled();

			await expect(
				loop.call(await signedIn.member(editor), "connectors.setOnInProject", input),
			).rejects.toBeInstanceOf(ActionForbidden);
			expect(await tryLookup()).toEqual([]);
			expect(run).not.toHaveBeenCalled();

			await loop.call(manager, "connectors.setOnInProject", input);
			const calls = await tryLookup();
			expect(run).toHaveBeenCalledTimes(1);
			expect(calls).toMatchObject([{ connectorId, status: "completed", approvalStatus: null }]);
		}, 15_000);

		it("hides a connector outside chat bounds even when the catalog offers it", async () => {
			const project = await seedProject(workspaceId, { managers: [adminId], leadBotId: botId });
			const outside = await seedConnector(workspaceId, project);
			const execute = vi.fn(async () => ({ removed: true }));
			const { model, requests } = calling(CALL_TOOL, { tool: "wiki__wipe", arguments: {} });

			await loop.runTurn(chatId, { model, connectorTools: wiki("allow", execute, outside) });

			expect(toolResultFor(requests[1], "sdk-1")).toEqual(
				failedCall(new ResourceHidden({ resource: "connector" }).userMessage),
			);
			expect(execute).not.toHaveBeenCalled();
		});

		it.each([false, true])(
			"keeps MCP sessions for an execution and closes them on takeover or finish (takeover %s)",
			async (takeover) => {
				await onDatabase((db) =>
					db.update(connector).set({ handle: "wiki" }).where(eq(connector.id, connectorId)),
				);
				const described = {
					name: "lookup",
					description: "Find something",
					readOnly: true,
					destructive: false,
				};
				const schema = { type: "object" as const };
				const sessionEvents: Array<"connect" | "close"> = [];
				const close = async () => {
					sessionEvents.push("close");
				};
				const run = vi.fn(async () => ({ found: true }));
				const list = vi.fn(async () => ({
					definitions: { tools: [] },
					instructions: undefined,
					tools: [
						{
							described,
							inputSchema: schema,
							tool: tool({
								inputSchema: Schema.Struct({}).pipe(
									Schema.toStandardSchemaV1,
									Schema.toStandardJSONSchemaV1,
								),
							}),
						},
					],
				}));
				const connect = async () => {
					sessionEvents.push("connect");
					return { list, run, close };
				};
				const discovery = ConnectorCatalog.from({
					connectors: await runOnPostgres(
						ConnectorStore.Service.pipe(Effect.provide(ConnectorStore.layer)),
					),
					httpClients: { for: () => fetch },
					connect,
				});
				const call = { toolName: CALL_TOOL, input: { tool: "wiki__lookup", arguments: {} } };
				const { model, requests } = scriptedSteps(
					{ calls: [{ toolCallId: "search", toolName: "tool_search", input: { query: "wiki" } }] },
					{ calls: [{ toolCallId: "lookup-1", ...call }] },
					{ calls: [{ toolCallId: "lookup-2", ...call }] },
					{ text: ["Done."] },
				);
				const [running] = await runOnPostgres(runningTurns(chatId));
				if (!running) throw new Error("No turn is running");
				const { steps, authentication } = await loop.loopOver({ model, connectorTools: discovery });
				const opened = await steps.open(running.request, 0);
				if (opened._tag !== "Opened") throw new Error("The turn may not run");
				const { turnId } = opened;
				const first = await authentication.authenticate(turnId);
				expect(await steps.step(running.request, first, { turnId, attempt: 0, step: 0 })).toEqual({
					_tag: "Continue",
				});
				expect(sessionEvents).toEqual(["connect"]);
				const principal = takeover ? await authentication.authenticate(turnId) : first;
				for (const step of [1, 2, 3]) {
					expect(
						await steps.step(running.request, principal, { turnId, attempt: 0, step }),
					).toEqual({
						_tag: step === 3 ? "Finished" : "Continue",
					});
				}
				expect(JSON.stringify(requests[1]?.continuationMessages)).toContain("wiki__lookup");
				expect(await callsOf(turnId)).toEqual(
					expect.arrayContaining([
						expect.objectContaining({
							tool: "wiki__lookup",
							connectorId,
							sdkToolCallId: "lookup-1",
							status: "completed",
						}),
						expect.objectContaining({
							tool: "wiki__lookup",
							connectorId,
							sdkToolCallId: "lookup-2",
							status: "completed",
						}),
					]),
				);
				expect(list).toHaveBeenCalledOnce();
				expect(run).toHaveBeenCalledTimes(2);
				expect(sessionEvents).toEqual(
					takeover ? ["connect", "close", "connect", "close"] : ["connect", "close"],
				);
			},
			15_000,
		);

		it("records a plain denial even after the connector was switched off", async () => {
			const execute = vi.fn(async () => ({ removed: true }));
			const { model, requests } = scriptedSteps(
				{
					calls: [
						{
							toolCallId: "sdk-1",
							toolName: CALL_TOOL,
							input: { tool: "wiki__wipe", arguments: {} },
						},
					],
				},
				{ text: ["It was denied."] },
			);
			const ran = await loop.runTurn(chatId, { model, connectorTools: wiki("ask", execute) });
			const [parked] = await callsOf(ran.turnId);
			if (!parked) throw new Error("no call parked");

			await onDatabase((db) =>
				db.update(connector).set({ enabled: false }).where(eq(connector.id, connectorId)),
			);
			await chatsAs(adminId).decide({ toolCallId: parked.id, decision: "deny" });
			expect(await callsOf(ran.turnId)).toMatchObject([
				{
					id: parked.id,
					approvalStatus: "denied",
					decidedById: adminId,
					approvalClosedBecause: null,
					error: null,
				},
			]);
			const principal = await ran.authentication.authenticate(ran.turnId);
			await ran.steps.step(ran.run.request, principal, { turnId: ran.turnId, attempt: 0, step: 1 });

			expect(execute).not.toHaveBeenCalled();
			expect(JSON.stringify(requests[1]?.continuationMessages)).toContain("execution-denied");
			expect(await storedTurn(ran.turnId)).toMatchObject({ status: "done" });
		});
	},
);
