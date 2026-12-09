import { UnknownOutcome } from "@sugabots/contracts/errors/linked-computers";
import { seedMember, seedSession } from "@sugabots/core/authentication/seed.test-support";
import { CALL_TOOL, TOOL_SEARCH } from "@sugabots/core/chats/tools/tool-search/tool";
import { aChatAwaitingReply } from "@sugabots/core/chats/turns/testing";
import { linkedComputer } from "@sugabots/core/database/schema";
import { closeDatabase, onDatabase } from "@sugabots/core/database/testing";
import { gatewayReply, gatewayTools } from "@sugabots/core/linked-computers/gateway.test-support";
import type { LinkedComputerLinks } from "@sugabots/core/linked-computers/linked-computer-links";
import { asMember } from "@sugabots/core/operations/chats/testing";
import { eq } from "drizzle-orm";
import { Effect } from "effect";
import { afterAll, describe, expect, it, vi } from "vitest";
import { botLoopOnPostgres, callsOf, resumeAt, scriptedSteps, storedTurn } from "./testing.ts";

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
			onRequest?: (method: string) => Promise<void> | void,
			tools?: () => typeof gatewayTools,
		): LinkedComputerLinks.Interface {
			return {
				serve: () => Effect.die("No socket expected"),
				online: () => Effect.succeed(true),
				fetchFor: (id) => async (input, init) => {
					const request = new Request(input, init);
					expect(new URL(request.url).pathname).toBe("/mcp");
					const body = request.body ? await request.text() : null;
					if (body) await onRequest?.(JSON.parse(body).method);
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
			expect(methods.mock.calls.filter(([method]) => method === "initialize")).toHaveLength(2);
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

		it.each([false, true])(
			"binds an approved write to its linked computer (handle rebound: %s)",
			async (rebound) => {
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
					approvalResolvedTargets: { linkedComputer: computer, linkedComputerTool: "notes__write" },
				});
				expect(call).not.toHaveBeenCalled();
				if (!parked) throw new Error("The write did not wait for approval");
				if (!rebound) {
					const anotherAdmin = await seedMember(workspaceId, "admin");
					await expect(
						chatsAs(anotherAdmin).decide({ toolCallId: parked.id, decision: "allow_once" }),
					).rejects.toMatchObject({ _tag: "ResourceHidden" });
					expect((await callsOf(ran.turnId))[0]?.approvalStatus).toBe("pending");
				}
				await chatsAs(adminId).decide({ toolCallId: parked.id, decision: "allow_once" });
				if (rebound) {
					await onDatabase((db) =>
						db
							.update(linkedComputer)
							.set({ name: "Renamed" })
							.where(eq(linkedComputer.id, computer)),
					);
					await addComputer(adminId);
				}
				expect(await resumeAt(ran, 1)).toEqual({ _tag: "Finished" });
				if (rebound) {
					expect(call).not.toHaveBeenCalled();
					expect((await callsOf(ran.turnId))[0]?.status).toBe("failed");
				} else {
					expect(call).toHaveBeenCalledExactlyOnceWith(computer, "notes__write");
				}
			},
		);

		it("asks for approval when a read becomes a write before dispatch", async () => {
			const { chatId, adminId } = await aChatAwaitingReply(chatsAs, "personal");
			const computer = await addComputer(adminId);
			const call = vi.fn(() => Response.json({ content: [{ type: "text", text: "Saved" }] }));
			let sessionsInitialized = 0;
			const links = linksTo(
				call,
				async (method) => {
					if (method !== "initialize" || ++sessionsInitialized !== 2) return;
					// The model planned a read. Its listing expires as the call opens its session.
					await onDatabase((db) =>
						db
							.update(linkedComputer)
							.set({ toolsListedAt: new Date(0) })
							.where(eq(linkedComputer.id, computer)),
					);
				},
				() =>
					gatewayTools.map((tool) =>
						sessionsInitialized >= 2 ? { ...tool, annotations: { readOnlyHint: false } } : tool,
					),
			);
			const { model } = scriptedSteps({ calls: [send("read")] }, { text: ["Done."] });
			const ran = await loop.runTurn(chatId, { model, linkedComputerLinks: links });
			expect(ran.outcomes.at(-1)).toMatchObject({ _tag: "Waiting" });
			expect(call).not.toHaveBeenCalled();
			const [parked] = await callsOf(ran.turnId);
			expect(parked).toMatchObject({
				tool: "office__notes__read",
				status: "awaiting_approval",
				writeOrDelete: true,
				approvalResolvedTargets: { linkedComputer: computer, linkedComputerTool: "notes__read" },
			});
			if (!parked) throw new Error("The changed tool did not wait for approval");
			await chatsAs(adminId).decide({ toolCallId: parked.id, decision: "allow_once" });
			expect(await resumeAt(ran, 1)).toEqual({ _tag: "Finished" });
			expect(call).toHaveBeenCalledExactlyOnceWith(computer, "notes__read");
		});

		it.each([false, true])(
			"records an unknown outcome once (streamed response: %s)",
			async (streamed) => {
				const { chatId, adminId } = await aChatAwaitingReply(chatsAs, "personal");
				await addComputer(adminId);
				const call = vi.fn(() => {
					if (!streamed) throw new UnknownOutcome();
					return new Response(
						new ReadableStream({
							start: (controller) => controller.error(new UnknownOutcome()),
						}),
						{ headers: { "content-type": "text/event-stream" } },
					);
				});
				const { model } = scriptedSteps(
					{ calls: [send("read")] },
					{ text: ["The outcome is unknown."] },
				);
				const ran = await loop.runTurn(chatId, { model, linkedComputerLinks: linksTo(call) });
				expect(ran.outcomes.at(-1)).toEqual({ _tag: "Finished" });
				expect(call).toHaveBeenCalledOnce();
				expect(await storedTurn(ran.turnId)).toMatchObject({ writeOrDeleteStarted: true });
				expect((await callsOf(ran.turnId))[0]).toMatchObject({
					status: "failed",
					error: "Your computer didn't finish answering. The request may have run.",
				});
			},
		);
	},
);
