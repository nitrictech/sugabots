import { UnknownOutcome } from "@sugabots/contracts/errors/linked-computers";
import { seedMember, seedSession } from "@sugabots/core/authentication/seed.test-support";
import { CALL_TOOL, TOOL_SEARCH } from "@sugabots/core/chats/tools/tool-search/tool";
import { aChatAwaitingReply } from "@sugabots/core/chats/turns/testing";
import { linkedComputer, turn } from "@sugabots/core/database/schema";
import { closeDatabase, onDatabase } from "@sugabots/core/database/testing";
import { gatewayReply, gatewayTools } from "@sugabots/core/linked-computers/gateway.test-support";
import type { LinkedComputerLinks } from "@sugabots/core/linked-computers/linked-computer-links";
import { asMember } from "@sugabots/core/operations/chats/testing";
import { Models } from "@sugabots/core/providers/models/models";
import { DisplayName } from "@sugabots/errors";
import { eq } from "drizzle-orm";
import { Duration, Effect } from "effect";
import { afterAll, describe, expect, it, vi } from "vitest";
import * as Steps from "./steps.ts";
import {
	botLoopOnPostgres,
	callsOf,
	controlledClock,
	resumeAt,
	scriptedSteps,
	storedTurn,
} from "./testing.ts";

describe.skipIf(!process.env.DATABASE_URL)(
	"linked computer tools through the bot loop",
	async () => {
		const loop = await botLoopOnPostgres([]);
		const chatsAs = (member: string) => asMember(loop.call, member);

		afterAll(closeDatabase);

		async function addComputer(memberId: string) {
			const link = await seedSession(memberId);
			const id = crypto.randomUUID();
			await onDatabase((db) =>
				db.insert(linkedComputer).values({
					id,
					memberId,
					name: "Office",
					platform: "linux",
					machineKey: crypto.randomUUID(),
					generation: crypto.randomUUID(),
					openedAt: new Date(),
					lastSeenAt: new Date(),
					linkSessionId: link.id,
				}),
			);
			return id;
		}

		const send = (tool: string) => ({
			toolCallId: "call",
			toolName: CALL_TOOL,
			input: { tool: `office__notes__${tool}`, arguments: {} },
		});

		function linksTo(
			call: (id: string, name: string) => Response,
			onRequest?: (method: string, signal: AbortSignal) => Promise<void> | void | Response,
			tools?: () => typeof gatewayTools,
		): LinkedComputerLinks.Interface {
			return {
				serve: () => Effect.die("No socket expected"),
				fetchFor: (id) => async (input, init) => {
					const request = new Request(input, init);
					expect(new URL(request.url).pathname).toBe("/mcp");
					const body = request.body ? await request.text() : null;
					const response = body && (await onRequest?.(JSON.parse(body).method, request.signal));
					if (response) return response;
					return gatewayReply(
						{ method: request.method, body },
						({ name }) => call(id, name),
						tools?.(),
					);
				},
			};
		}

		it("finds a read tool through tool_search and runs it without approval", async () => {
			const { chatId, adminId } = await aChatAwaitingReply(chatsAs, "personal");
			const computer = await addComputer(adminId);
			const call = vi.fn(() => Response.json({ content: [{ type: "text", text: "A note" }] }));
			const { model, requests } = scriptedSteps(
				{
					calls: [
						{
							toolCallId: "search",
							toolName: TOOL_SEARCH,
							input: { query: "office__notes__read" },
						},
					],
				},
				{ calls: [send("read")] },
				{ text: ["Here is the note."] },
			);
			const methods = vi.fn();
			const ran = await loop.runTurn(chatId, {
				model,
				linkedComputerLinks: linksTo(call, methods),
			});
			expect(methods.mock.calls.filter(([method]) => method === "tools/list")).toHaveLength(1);
			expect(methods.mock.calls.filter(([method]) => method === "initialize")).toHaveLength(1);
			expect(ran.outcomes.at(-1)).toEqual({ _tag: "Finished" });
			expect(call).toHaveBeenCalledExactlyOnceWith(computer, "notes__read");
			const recorded = await callsOf(ran.turnId);
			expect(recorded).toEqual(
				expect.arrayContaining([
					expect.objectContaining({
						tool: TOOL_SEARCH,
						output: {
							tools: expect.arrayContaining([
								expect.objectContaining({ tool: "office__notes__read" }),
							]),
						},
					}),
					expect.objectContaining({
						tool: "office__notes__read",
						status: "completed",
						approvalStatus: null,
					}),
				]),
			);
			expect(JSON.stringify(requests[0])).toContain("Office");
		});

		it.each(["unchanged", "renamed", "forgotten"] as const)(
			"uses the approved target when the computer is %s",
			async (change) => {
				const { chatId, adminId, workspaceId } = await aChatAwaitingReply(chatsAs, "personal");
				const computer = await addComputer(adminId);
				const call = vi.fn(() => Response.json({ content: [{ type: "text", text: "Saved" }] }));
				const { model } = scriptedSteps({ calls: [send("write")] }, { text: ["Done."] });
				const ran = await loop.runTurn(chatId, { model, linkedComputerLinks: linksTo(call) });
				expect(ran.outcomes.at(-1)).toMatchObject({ _tag: "Waiting" });
				const [parked] = await callsOf(ran.turnId);
				expect(parked).toMatchObject({
					tool: "office__notes__write",
					status: "awaiting_approval",
					writeOrDelete: true,
					linkedComputerId: computer,
					remoteToolName: "notes__write",
				});
				expect(call).not.toHaveBeenCalled();
				if (!parked) throw new Error("The write did not wait for approval");
				if (change === "unchanged") {
					const anotherAdmin = await seedMember(workspaceId, "admin");
					await expect(
						chatsAs(anotherAdmin).decide({ toolCallId: parked.id, decision: "allow_once" }),
					).rejects.toMatchObject({ _tag: "ResourceHidden" });
					expect((await callsOf(ran.turnId))[0]?.approvalStatus).toBe("pending");
				}
				await chatsAs(adminId).decide({ toolCallId: parked.id, decision: "allow_once" });
				if (change === "renamed") {
					await onDatabase((db) =>
						db
							.update(linkedComputer)
							.set({ name: "Renamed" })
							.where(eq(linkedComputer.id, computer)),
					);
				}
				if (change === "forgotten") {
					await onDatabase((db) =>
						db.delete(linkedComputer).where(eq(linkedComputer.id, computer)),
					);
				}
				if (change !== "unchanged") await addComputer(adminId);

				expect(await resumeAt(ran, 1)).toEqual({ _tag: "Finished" });
				if (change === "forgotten") {
					expect(call).not.toHaveBeenCalled();
					expect((await callsOf(ran.turnId))[0]?.status).toBe("failed");
				} else {
					expect(call).toHaveBeenCalledExactlyOnceWith(computer, "notes__write");
					expect((await callsOf(ran.turnId))[0]?.status).toBe("completed");
				}
			},
		);

		it.each([false, true])(
			"checks a refreshed write tool before dispatch (new required argument: %s)",
			async (needsArgument) => {
				const { chatId, adminId } = await aChatAwaitingReply(chatsAs, "personal");
				const computer = await addComputer(adminId);
				const call = vi.fn(() => Response.json({ content: [{ type: "text", text: "Saved" }] }));
				let listingExpired = false;
				const links = linksTo(call, undefined, () =>
					gatewayTools.map((tool) =>
						listingExpired
							? {
									...tool,
									annotations: { readOnlyHint: false },
									inputSchema: needsArgument
										? { type: "object", required: ["note"] }
										: tool.inputSchema,
								}
							: tool,
					),
				);
				const { model } = scriptedSteps({ calls: [send("read")] }, { text: ["Done."] });
				const ran = await loop.runTurn(
					chatId,
					{ model, linkedComputerLinks: links },
					{
						beforeRecord: async (method) => {
							if (method !== "recordToolCall" || listingExpired) return;
							// The call was planned against a read tool before its listing expired.
							listingExpired = true;
							await onDatabase((db) =>
								db
									.update(linkedComputer)
									.set({ toolsListedAt: new Date(0) })
									.where(eq(linkedComputer.id, computer)),
							);
						},
					},
				);
				expect(call).not.toHaveBeenCalled();
				const [recorded] = await callsOf(ran.turnId);
				if (needsArgument) {
					expect(ran.outcomes.at(-1)).toEqual({ _tag: "Finished" });
					expect(recorded).toMatchObject({
						status: "failed",
						approvalStatus: null,
						error: expect.stringContaining("needs note"),
					});
					return;
				}
				expect(ran.outcomes.at(-1)).toMatchObject({ _tag: "Waiting" });
				expect(recorded).toMatchObject({
					tool: "office__notes__read",
					status: "awaiting_approval",
					writeOrDelete: true,
					linkedComputerId: computer,
					remoteToolName: "notes__read",
				});
				if (!recorded) throw new Error("The changed tool did not wait for approval");
				await chatsAs(adminId).decide({ toolCallId: recorded.id, decision: "allow_once" });
				expect(await resumeAt(ran, 1)).toEqual({ _tag: "Finished" });
				expect(call).toHaveBeenCalledExactlyOnceWith(computer, "notes__read");
			},
		);

		it("does not resend an approved write interrupted after dispatch", async () => {
			const { chatId, adminId } = await aChatAwaitingReply(chatsAs, "personal");
			await addComputer(adminId);
			const dispatched = Promise.withResolvers<void>();
			const calls = vi.fn();
			const links = linksTo(
				() => Response.json({}),
				(method, signal) => {
					if (method !== "tools/call") return;
					calls();
					dispatched.resolve();
					return new Promise<void>((resolve) => {
						if (signal.aborted) resolve();
						else signal.addEventListener("abort", () => resolve(), { once: true });
					});
				},
			);
			const time = await controlledClock();
			const { model } = scriptedSteps({ calls: [send("write")] });
			const ran = await loop.runTurn(
				chatId,
				{ model, linkedComputerLinks: links },
				{ clock: time.clock },
			);

			expect(ran.outcomes).toEqual([expect.objectContaining({ _tag: "Waiting" })]);
			const [parked] = await callsOf(ran.turnId);
			if (!parked) throw new Error("The write did not wait for approval");
			await chatsAs(adminId).decide({ toolCallId: parked.id, decision: "allow_once" });
			const resumed = resumeAt(ran, 1);

			await dispatched.promise;
			await time.waiting(1, Steps.timing.stepTimeout);
			await time.adjust(Steps.timing.stepTimeout);
			expect(await resumed).toEqual({ _tag: "Finished" });
			expect(calls).toHaveBeenCalledOnce();
			expect(await storedTurn(ran.turnId)).toMatchObject({
				status: "failed",
				retrying: false,
				writeOrDeleteStarted: true,
			});
		});

		it("retries the turn after a read followed by a retryable model error", async () => {
			const { chatId, adminId } = await aChatAwaitingReply(chatsAs, "personal");
			const computer = await addComputer(adminId);
			const call = vi.fn(() => Response.json({ content: [{ type: "text", text: "A note" }] }));
			const time = await controlledClock();
			const retryDelay = Duration.seconds(2);
			const { model, requests } = scriptedSteps(
				{ calls: [send("read")] },
				new Models.ProviderServerError({
					provider: DisplayName.fromRecord("Test provider"),
					model: DisplayName.fromRecord("test-model"),
					cause: new Error("provider down"),
				}),
				{ calls: [send("read")] },
				{ text: ["Here is the note."] },
			);
			const workflow = await loop.runWorkflow(
				chatId,
				{ model, linkedComputerLinks: linksTo(call) },
				{ clock: time.clock },
			);
			await Promise.race([
				time.waiting(1, retryDelay),
				workflow.completed().then(() => {
					throw new Error("Expected the turn to wait before retrying");
				}),
			]);
			const [failed] = await onDatabase((db) =>
				db.select().from(turn).where(eq(turn.executionId, workflow.executionId)),
			);
			expect(failed).toMatchObject({
				status: "failed",
				retrying: true,
				writeOrDeleteStarted: false,
			});
			if (!failed) throw new Error("Expected the turn to fail before its retry");
			expect(call).toHaveBeenCalledExactlyOnceWith(computer, "notes__read");

			await time.adjust(retryDelay);
			await workflow.completed();
			expect(requests).toHaveLength(4);
			expect(call.mock.calls).toEqual([
				[computer, "notes__read"],
				[computer, "notes__read"],
			]);
			expect(await storedTurn(failed.id)).toMatchObject({ status: "done" });
		});

		it.each(["direct", "wrapped", "response body"] as const)(
			"records an unknown outcome once (%s)",
			async (errorSource) => {
				const { chatId, adminId } = await aChatAwaitingReply(chatsAs, "personal");
				await addComputer(adminId);
				const onRequest = vi.fn((method: string) => {
					if (method !== "tools/call") return;
					const error = new UnknownOutcome();
					if (errorSource === "direct") throw error;
					const wrapped = new Error("MCP request failed", {
						cause: new Error("Transport failed", { cause: error }),
					});
					if (errorSource === "wrapped") throw wrapped;
					return new Response(
						new ReadableStream({
							start: (controller) => controller.error(wrapped),
						}),
						{ headers: { "content-type": "application/json" } },
					);
				});
				const { model } = scriptedSteps(
					{ calls: [send("read")] },
					{ text: ["The outcome is unknown."] },
				);
				const ran = await loop.runTurn(chatId, {
					model,
					linkedComputerLinks: linksTo(() => {
						throw new Error("Expected transport to fail");
					}, onRequest),
				});
				expect(ran.outcomes.at(-1)).toEqual({ _tag: "Finished" });
				expect(onRequest.mock.calls.filter(([method]) => method === "tools/call")).toHaveLength(1);
				expect(await storedTurn(ran.turnId)).toMatchObject({ writeOrDeleteStarted: false });
				expect((await callsOf(ran.turnId))[0]).toMatchObject({
					status: "failed",
					error: "Your computer didn't finish answering. The request may have run.",
				});
			},
		);
	},
);
