import { ResourceHidden } from "@sugabots/contracts/errors/proofs";
import { WebToolOff } from "@sugabots/contracts/errors/web";
import { WEB_FETCH_TOOL, WEB_SEARCH_TOOL } from "@sugabots/contracts/operations/web";
import {
	seedAutomation,
	seedBot,
	seedMember,
	seedProject,
	seedRun,
} from "@sugabots/core/authentication/seed.test-support";
import { startBotChat } from "@sugabots/core/chats/chats/testing";
import { seedChat } from "@sugabots/core/chats/seed.test-support";
import { aChatAwaitingReply } from "@sugabots/core/chats/turns/testing";
import { Turns } from "@sugabots/core/chats/turns/turns";
import type { CommittedEvent } from "@sugabots/core/database/events/outbox";
import { bot, turn } from "@sugabots/core/database/schema";
import { closeDatabase, onDatabase, runOnPostgres } from "@sugabots/core/database/testing";
import { asMember } from "@sugabots/core/operations/chats/testing";
import { Egress } from "@sugabots/core/providers/network/egress";
import { unimplemented } from "@sugabots/core/testing";
import { eq } from "drizzle-orm";
import { Context } from "effect";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
	botLoopOnPostgres,
	calling,
	callsOf,
	enableWebSearch,
	examplePage,
	resumeAt,
	scriptedSteps,
	searchBaseUrl,
	storedReply,
} from "./testing.ts";

/**
 * The web tools through the bot loop on Postgres: web_fetch and web_search
 * through egress, what the model is given back, and when a run's calls wait
 * for approval or are refused.
 */
describe.skipIf(!process.env.DATABASE_URL)("a turn's web tools, against Postgres", async () => {
	const delivered: CommittedEvent[] = [];
	let afterCommit: ((events: readonly CommittedEvent[]) => Promise<void>) | undefined;
	const loop = await botLoopOnPostgres(delivered, async (events) => afterCommit?.(events));
	const chatsAs = (memberId: string) => asMember(loop.call, memberId);
	let chatId: string;
	let workspaceId: string;
	let adminId: string;

	afterAll(async () => {
		await closeDatabase();
	});

	beforeEach(async () => {
		({ chatId, workspaceId, adminId } = await aChatAwaitingReply(chatsAs, "project"));
		delivered.length = 0;
		afterCommit = undefined;
	});

	const fetchedPage = {
		ok: true,
		page: {
			url: examplePage.url,
			finalUrl: examplePage.url,
			title: null,
			contentType: "text/plain",
			text: "Hello!",
			truncated: false,
		},
	};

	it("calls web_fetch through egress and gives the next model request its recorded result", async () => {
		await enableWebSearch(workspaceId, adminId);
		const webFetch = vi.fn(async () => examplePage.response());
		const { model, requests } = scriptedSteps(
			{
				text: ["Looking. "],
				calls: [{ toolCallId: "sdk-1", toolName: WEB_FETCH_TOOL, input: { url: examplePage.url } }],
			},
			{ text: ["Found it."] },
		);

		const workflow = await loop.runWorkflow(chatId, {
			model,
			egress: unimplemented(Egress.Service, { webFetch }),
		});

		await Promise.race([
			workflow.completed(),
			workflow.suspended().then(() => {
				throw new Error("Ordinary chat asked for approval");
			}),
		]);
		const [opened] = await onDatabase((db) =>
			db.select({ id: turn.id }).from(turn).where(eq(turn.executionId, workflow.executionId)),
		);
		if (!opened) throw new Error("No turn opened");

		expect(webFetch).toHaveBeenCalledExactlyOnceWith(
			new URL(examplePage.url),
			expect.objectContaining({
				signal: expect.any(AbortSignal),
			}),
		);

		expect(requests).toHaveLength(2);
		expect(requests.map(({ step }) => step)).toEqual([0, 1]);
		// The first request offers the tool without running it; the second carries its result.
		expect(requests[0]?.tools?.[WEB_FETCH_TOOL]?.execute).toBeUndefined();
		expect(requests[1]?.continuationMessages).toEqual([
			expect.objectContaining({ role: "assistant" }),
			{
				role: "tool",
				content: [
					{
						type: "tool-result",
						toolCallId: "sdk-1",
						toolName: WEB_FETCH_TOOL,
						output: { type: "json", value: fetchedPage },
					},
				],
			},
		]);
		const reply = await storedReply(opened.id);
		expect(await callsOf(opened.id)).toMatchObject([
			{
				tool: WEB_FETCH_TOOL,
				step: 0,
				sdkToolCallId: "sdk-1",
				input: { url: examplePage.url },
				output: fetchedPage,
				approvalStatus: null,
				writeOrDelete: false,
				status: "completed",
				atOffset: "Looking. ".length,
				messageId: reply?.id,
			},
		]);
		expect(reply).toMatchObject({ status: "complete", content: "Looking. Found it." });
	});

	async function askToRead(botId: string, member = adminId) {
		const { chat } = await startBotChat(chatsAs(member), {
			botId,
			messageId: crypto.randomUUID(),
			content: "Read the example page.",
		});
		return chat.id;
	}

	it("applies a chat choice to waiting pages, later steps and later replies in that chat", async () => {
		await enableWebSearch(workspaceId, adminId);
		const chats = chatsAs(adminId);
		const selected = await seedBot(workspaceId, {
			createdById: adminId,
			model: "m",
			visibility: "personal",
		});
		const directChat = await askToRead(selected.id);
		const webFetch = vi.fn(async () => examplePage.response());
		const egress = unimplemented(Egress.Service, { webFetch });
		const read = (page: string) => ({
			toolCallId: page,
			toolName: WEB_FETCH_TOOL,
			input: { url: `${examplePage.url}?${page}` },
		});
		const { model } = scriptedSteps(
			{ calls: [read("first"), read("second")] },
			{ calls: [read("third")] },
			{ text: ["Done."] },
		);
		const workflow = await loop.runWorkflow(directChat, { model, egress });
		await workflow.suspended();
		const { waiting } = await chats.approvals(workspaceId);
		expect(waiting).toHaveLength(2);
		const first = waiting[0];
		if (!first) throw new Error("No page waiting for approval");
		expect(first.call.approval?.canRememberWebPages).toBe(true);
		expect(webFetch).not.toHaveBeenCalled();
		await chats.decide({ toolCallId: first.call.id, decision: "allow_chat" });
		await workflow.completed();
		expect(webFetch).toHaveBeenCalledTimes(3);
		await chats.send({
			chatId: directChat,
			retryKey: crypto.randomUUID(),
			message: "Another page.",
		});
		const fetchPage = (id: string) =>
			loop.runTurn(id, { model: calling(WEB_FETCH_TOOL, read("fourth").input).model, egress });
		expect((await fetchPage(directChat)).outcomes.at(-1)?._tag).toBe("Finished");
		expect((await fetchPage(await askToRead(selected.id))).outcomes.at(-1)?._tag).toBe("Waiting");
		expect(webFetch).toHaveBeenCalledTimes(4);
	});

	it("remembers a member's choice across direct chats with one bot until revoked", async () => {
		await enableWebSearch(workspaceId, adminId);
		const chats = chatsAs(adminId);
		const botOptions = { createdById: adminId, model: "m", visibility: "public" } as const;
		const selected = await seedBot(workspaceId, botOptions);
		const webFetch = vi.fn(async () => examplePage.response());
		const fetchPage = async (member = adminId, botId = selected.id) =>
			loop.runTurn(await askToRead(botId, member), {
				model: calling(WEB_FETCH_TOOL, { url: examplePage.url }).model,
				egress: unimplemented(Egress.Service, { webFetch }),
			});
		const first = await fetchPage();
		const [call] = await callsOf(first.turnId);
		if (!call) throw new Error("No page waiting for approval");
		await chats.decide({ toolCallId: call.id, decision: "allow_always" });
		expect(await resumeAt(first, 1)).toEqual({ _tag: "Finished" });
		expect((await fetchPage()).outcomes.at(-1)?._tag).toBe("Finished");
		const other = await seedMember(workspaceId, "editor");
		expect((await fetchPage(other)).outcomes.at(-1)?._tag).toBe("Waiting");
		const otherBot = await seedBot(workspaceId, botOptions);
		expect((await fetchPage(adminId, otherBot.id)).outcomes.at(-1)?._tag).toBe("Waiting");

		const user = await chats.principal();
		const home = await chats.openBot(selected.id);
		const { settings } = await loop.call(user, "projects.directChatAccess", home);
		expect(settings.webPages).toBe("all");
		await loop.call(user, "projects.setDirectChatAccess", {
			...home,
			settings: { ...settings, webPages: undefined },
		});
		const afterReset = await fetchPage();
		expect(afterReset.outcomes.at(-1)?._tag).toBe("Waiting");
		const [pending] = await callsOf(afterReset.turnId);
		if (!pending) throw new Error("No page waiting for approval after reset");
		await loop.call(user, "bots.update", {
			botId: selected.id,
			changes: { instructions: "Use the new research policy." },
		});
		await expect(
			chats.decide({ toolCallId: pending.id, decision: "allow_always" }),
		).rejects.toMatchObject({ _tag: "ToolApprovalConflict", reason: "projectAccessChanged" });
		expect(
			(await loop.call(user, "projects.directChatAccess", home)).settings.webPages,
		).toBeUndefined();
		expect(webFetch).toHaveBeenCalledTimes(2);
	});

	it.each([
		{
			source: "webhook",
			switchedOff: false,
			name: "honors a webhook run's approval even when the approver leaves",
		},
		{ source: "github", switchedOff: false, name: "allows a GitHub run's fetch" },
		{
			source: "shared",
			switchedOff: false,
			name: "allows a Shared bot to fetch a page in a direct chat",
		},
		{
			source: "personal",
			switchedOff: true,
			name: "closes a fetch approval after switch-off",
		},
	] as const)(
		"$name after showing the full URL to the approver",
		async ({ source, switchedOff }) => {
			await enableWebSearch(workspaceId, adminId);
			const direct = source === "personal" || source === "shared";
			const member = await seedMember(workspaceId, "editor");
			const selected = await seedBot(workspaceId, {
				createdById: member,
				model: "m",
				visibility: source === "personal" ? "personal" : "public",
			});
			const approver = source === "webhook" ? await seedMember(workspaceId, "admin") : member;
			let sourceChat: string;
			if (direct) {
				sourceChat = await askToRead(selected.id, member);
			} else {
				const projectId = await seedProject(workspaceId, {
					leadBotId: selected.id,
					managers: [adminId, approver],
				});
				const automationId = await seedAutomation(workspaceId, projectId);
				await onDatabase((db) =>
					seedChat(db, {
						workspaceId,
						kind: "automation_feed",
						automationId,
						title: "Page review",
					}),
				);
				const started = await seedRun(workspaceId, automationId, selected.id, source);
				await runOnPostgres(
					Context.get(loop.services, Turns.Service).ask({
						chatId: started.chat,
						botId: selected.id,
						triggerMessageId: started.triggerMessage,
						reason: "automation",
					}),
				);
				sourceChat = started.chat;
			}

			const other = direct ? adminId : await seedMember(workspaceId, "editor");
			const url = `${examplePage.url}?edition=full&language=en`;
			const webFetch = vi.fn(async () => examplePage.response());
			const ran = await loop.runTurn(sourceChat, {
				model: calling(WEB_FETCH_TOOL, { url }).model,
				egress: unimplemented(Egress.Service, { webFetch }),
			});

			const { turnId } = ran;
			const [parked] = await callsOf(turnId);
			if (!parked) throw new Error("No call waiting for approval");
			expect(webFetch).not.toHaveBeenCalled();
			const { waiting } = await chatsAs(approver).approvals(workspaceId);
			expect(waiting).toMatchObject([
				{ call: { id: parked.id, tool: WEB_FETCH_TOOL, input: { url } } },
			]);
			if (!direct) {
				expect(waiting[0]?.call.approval?.canRememberWebPages).toBeUndefined();
				await expect(
					chatsAs(approver).decide({ toolCallId: parked.id, decision: "allow_always" }),
				).rejects.toMatchObject({ _tag: "ActionForbidden" });
			}
			await expect(
				chatsAs(other).decide({ toolCallId: parked.id, decision: "allow_once" }),
			).rejects.toMatchObject({
				userMessage: new ResourceHidden({ resource: "approval" }).userMessage,
			});

			if (switchedOff) {
				await loop.call(await chatsAs(member).principal(), "bots.update", {
					botId: selected.id,
					changes: { disabledTools: [WEB_FETCH_TOOL] },
				});
				await expect(
					chatsAs(approver).decide({ toolCallId: parked.id, decision: "allow_always" }),
				).rejects.toMatchObject({ _tag: "ToolApprovalConflict", reason: "toolSwitchedOff" });
				const home = await chatsAs(member).openBot(selected.id);
				const access = await loop.call(
					await chatsAs(member).principal(),
					"projects.directChatAccess",
					home,
				);
				expect(access.settings.webPages).toBeUndefined();
				expect(await resumeAt(ran, 1)).toEqual({ _tag: "Finished" });
				expect(await callsOf(turnId)).toMatchObject([
					{ id: parked.id, status: "failed", approvalStatus: "denied", decidedById: null },
				]);
				expect(webFetch).not.toHaveBeenCalled();
				return;
			}

			await chatsAs(approver).decide({ toolCallId: parked.id, decision: "allow_once" });
			if (source === "webhook") {
				await loop.call(await chatsAs(approver).principal(), "workspaces.leave", {
					workspace: workspaceId,
				});
			}
			expect(await resumeAt(ran, 1)).toEqual({ _tag: "Finished" });
			expect(webFetch).toHaveBeenCalledExactlyOnceWith(
				new URL(url),
				expect.objectContaining({ signal: expect.any(AbortSignal) }),
			);
			expect(await callsOf(turnId)).toMatchObject([
				{ id: parked.id, status: "completed", approvalStatus: "allowed", decidedById: approver },
			]);
		},
	);

	it("tells the model what was wrong with a call's input, without making the call", async () => {
		const { model, requests } = scriptedSteps(
			{ calls: [{ toolCallId: "sdk-1", toolName: WEB_FETCH_TOOL, input: { url: 3 } }] },
			{ text: ["Sorry."] },
		);

		const ran = await loop.runTurn(chatId, { model });

		expect(await callsOf(ran.turnId)).toEqual([]);
		expect(JSON.stringify(requests[1]?.continuationMessages)).toContain(
			"The input didn't match the tool's input schema",
		);
	});

	it("uses the workspace search provider and decodes the query before recording it", async () => {
		await enableWebSearch(workspaceId, adminId);
		const result = {
			title: "Example",
			url: examplePage.url,
			snippet: "A sample page",
			published: null,
		};
		const search = vi.fn(async () =>
			Response.json({
				results: Array.from({ length: 6 }, () => ({
					title: result.title,
					url: result.url,
					content: result.snippet,
				})),
			}),
		);
		const forProvider = vi.fn(() => search);
		const { model, requests } = scriptedSteps(
			{
				calls: [
					{
						toolCallId: "search",
						toolName: WEB_SEARCH_TOOL,
						input: { query: "  Example Domain  " },
					},
				],
			},
			{ text: ["Found it."] },
		);

		const ran = await loop.runTurn(chatId, {
			model,
			egress: unimplemented(Egress.Service, { providers: { for: forProvider } }),
		});

		expect(requests[0]?.tools).toHaveProperty(WEB_SEARCH_TOOL);
		expect(forProvider).toHaveBeenCalledExactlyOnceWith({ baseUrl: searchBaseUrl });
		expect(search).toHaveBeenCalledExactlyOnceWith(
			new URL(`${searchBaseUrl}/search?q=Example+Domain&format=json`),
			expect.objectContaining({ signal: expect.any(AbortSignal) }),
		);
		expect(ran.outcomes).toEqual([{ _tag: "Continue" }, { _tag: "Finished" }]);
		expect(await callsOf(ran.turnId)).toMatchObject([
			{
				tool: WEB_SEARCH_TOOL,
				input: { query: "Example Domain", count: 5 },
				status: "completed",
				approvalStatus: null,
				writeOrDelete: false,
				output: { ok: true, results: Array.from({ length: 5 }, () => result) },
			},
		]);
	});

	it("gives a failed search the provider's message without an administrative link", async () => {
		await enableWebSearch(workspaceId, adminId);
		const { model, requests } = scriptedSteps(
			{
				calls: [
					{ toolCallId: "search", toolName: WEB_SEARCH_TOOL, input: { query: "Example Domain" } },
				],
			},
			{ text: ["The provider is rate limited."] },
		);
		const providerMessage = "Rate limit exceeded. Upgrade your plan for more searches.";
		const ran = await loop.runTurn(chatId, {
			model,
			egress: unimplemented(Egress.Service, {
				providers: { for: () => async () => new Response(providerMessage, { status: 429 }) },
			}),
		});

		expect(await callsOf(ran.turnId)).toMatchObject([
			{
				tool: WEB_SEARCH_TOOL,
				status: "completed",
				output: {
					ok: false,
					reason: "SearXNG answered HTTP 429",
					providerMessage,
				},
			},
		]);
		expect(JSON.stringify(requests[1]?.continuationMessages)).not.toContain("/settings/search");
	});

	it.each(["workspace", "bot"])(
		"refuses a webhook run’s web calls without approval when web access is off for the %s",
		async (disabledFor) => {
			const assistant = await seedBot(workspaceId, {
				assistantOf: adminId,
				visibility: "personal",
			});
			if (disabledFor === "bot") await enableWebSearch(workspaceId, adminId);
			await onDatabase((db) =>
				db
					.update(bot)
					.set({
						model: "m",
						disabledTools: disabledFor === "bot" ? [WEB_FETCH_TOOL, WEB_SEARCH_TOOL] : [],
					})
					.where(eq(bot.id, assistant.id)),
			);
			const automation = await seedAutomation(workspaceId, assistant.defaultProject);
			const started = await seedRun(workspaceId, automation, assistant.id, "webhook");
			await runOnPostgres(
				Context.get(loop.services, Turns.Service).ask({
					chatId: started.chat,
					botId: assistant.id,
					triggerMessageId: started.triggerMessage,
					reason: "automation",
				}),
			);
			const webFetch = vi.fn();
			const forProvider = vi.fn();
			const { model, requests } = scriptedSteps(
				{
					calls: [
						{ toolCallId: "fetch", toolName: WEB_FETCH_TOOL, input: { url: examplePage.url } },
						{ toolCallId: "search", toolName: WEB_SEARCH_TOOL, input: { query: "Example Domain" } },
					],
				},
				{ text: ["Web access is off."] },
			);

			const ran = await loop.runTurn(started.chat, {
				model,
				egress: unimplemented(Egress.Service, { webFetch, providers: { for: forProvider } }),
			});

			expect(requests[0]?.tools).toHaveProperty(WEB_FETCH_TOOL);
			expect(requests[0]?.tools).toHaveProperty(WEB_SEARCH_TOOL);
			expect(webFetch).not.toHaveBeenCalled();
			expect(forProvider).not.toHaveBeenCalled();
			const error = new WebToolOff().userMessage;
			expect(await callsOf(ran.turnId)).toEqual(
				expect.arrayContaining(
					[WEB_FETCH_TOOL, WEB_SEARCH_TOOL].map((tool) =>
						expect.objectContaining({ tool, status: "failed", approvalStatus: null, error }),
					),
				),
			);
			expect(JSON.stringify(requests[1]?.continuationMessages)).toContain(error);
		},
	);

	it.each(["webhook", "github"] as const)(
		"discovers tools without approval but asks the Personal bot's member before web search in a %s run",
		async (trigger) => {
			await enableWebSearch(workspaceId, adminId);
			const assistant = await seedBot(workspaceId, {
				assistantOf: adminId,
				visibility: "personal",
			});
			await onDatabase((db) => db.update(bot).set({ model: "m" }).where(eq(bot.id, assistant.id)));
			const automation = await seedAutomation(workspaceId, assistant.defaultProject);
			const started = await seedRun(workspaceId, automation, assistant.id, trigger);
			await runOnPostgres(
				Context.get(loop.services, Turns.Service).ask({
					chatId: started.chat,
					botId: assistant.id,
					triggerMessageId: started.triggerMessage,
					reason: "automation",
				}),
			);
			const search = vi.fn(async () => Response.json({ results: [] }));
			const { model, requests } = scriptedSteps(
				{
					calls: [
						{ toolCallId: "lookup", toolName: "tool_search", input: { query: "example" } },
						{
							toolCallId: "search",
							toolName: WEB_SEARCH_TOOL,
							input: { query: "  Example Domain  " },
						},
					],
				},
				{ text: ["The search is finished."] },
			);

			const ran = await loop.runTurn(started.chat, {
				model,
				egress: unimplemented(Egress.Service, { providers: { for: () => search } }),
			});
			expect(requests[0]?.tools).not.toHaveProperty("workspace_guide");

			const calls = await callsOf(ran.turnId);
			const parked = calls.find(({ tool }) => tool === WEB_SEARCH_TOOL);
			const lookup = calls.find(({ tool }) => tool === "tool_search");
			if (!lookup) throw new Error("No tool lookup recorded");
			expect(lookup).toMatchObject({
				status: "completed",
				approvalStatus: null,
				writeOrDelete: false,
				output: { tools: [] },
			});
			if (!parked) throw new Error("No search parked for approval");
			expect(ran.outcomes).toEqual([
				{ _tag: "Waiting", approvals: [parked.approvalId], taken: true },
			]);
			expect(parked).toMatchObject({
				tool: WEB_SEARCH_TOOL,
				input: { query: "Example Domain", count: 5 },
				approvalStatus: "pending",
				writeOrDelete: false,
			});
			expect(search).not.toHaveBeenCalled();
			const otherAdmin = await seedMember(workspaceId, "admin");
			await expect(
				chatsAs(otherAdmin).decide({ toolCallId: parked.id, decision: "allow_once" }),
			).rejects.toMatchObject({ _tag: "ResourceHidden", resource: "approval" });
			await chatsAs(adminId).decide({ toolCallId: parked.id, decision: "allow_once" });
			const principal = await ran.authentication.authenticate(ran.turnId);

			expect(
				await ran.steps.step(ran.run.request, principal, {
					turnId: ran.turnId,
					attempt: 0,
					step: 1,
				}),
			).toEqual({ _tag: "Finished" });

			expect(search).toHaveBeenCalledOnce();
			expect((await callsOf(ran.turnId)).find(({ id }) => id === lookup.id)).toMatchObject({
				status: "completed",
				approvalStatus: null,
				decidedById: null,
			});
			expect(
				(await callsOf(ran.turnId)).filter(({ tool }) => tool === WEB_SEARCH_TOOL),
			).toMatchObject([
				{
					id: parked.id,
					status: "completed",
					approvalStatus: "allowed",
					output: { ok: true, results: [] },
				},
			]);
			expect(JSON.stringify(requests[1]?.continuationMessages)).toContain('"results":[]');
		},
	);
});
