import { randomUUID } from "node:crypto";
import { chatStream } from "@sugabots/contracts";
import {
	seedBot,
	seedConnector,
	seedMember,
	seedMessage,
	seedProject,
	seedProjectChat,
	seedWorkspace,
} from "@sugabots/core/authentication/seed.test-support";
import { AutomationRunner } from "@sugabots/core/chats/automations/automation-runner";
import { startRunning } from "@sugabots/core/chats/automations/testing";
import { startBotChat } from "@sugabots/core/chats/chats/testing";
import { CALL_TOOL } from "@sugabots/core/chats/tools/tool-search/tool";
import { releaseTurn, runningTurns, waitingTurns } from "@sugabots/core/chats/turns/testing";
import { Turns } from "@sugabots/core/chats/turns/turns";
import { EventBus } from "@sugabots/core/database/events/bus";
import type { CommittedEvent } from "@sugabots/core/database/events/outbox";
import { automationRun, bot, message, projectBot, turn } from "@sugabots/core/database/schema";
import {
	closeDatabase,
	onDatabase,
	onPostgres,
	runOnPostgres,
} from "@sugabots/core/database/testing";
import { asMember } from "@sugabots/core/operations/chats/testing";
import { Models } from "@sugabots/core/providers/models/models";
import { DisplayName } from "@sugabots/errors";
import { and, eq } from "drizzle-orm";
import { Context, Duration, Effect, Stream } from "effect";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
	botLoopOnPostgres,
	callsOf,
	controlledClock,
	parkedCallOf,
	type ScriptedStep,
	scriptedSteps,
	storedReply,
	storedTurn,
	toolResultFor,
	wikiWipe,
} from "./testing.ts";
import type { StepPlace } from "./turn.workflow.ts";

/**
 * Only the asker can choose to steer a turn. Other members get their own turns.
 * Project members may interrupt a reply mid-step, between steps or while it
 * waits for approval.
 */
describe.skipIf(!process.env.DATABASE_URL)("steering and interrupting a turn", async () => {
	const delivered: CommittedEvent[] = [];
	let afterCommit: ((events: readonly CommittedEvent[]) => Promise<void>) | undefined;
	const loop = await botLoopOnPostgres(delivered, async (events) => afterCommit?.(events));
	const chatsAs = (memberId: string) => asMember(loop.call, memberId);
	let workspaceId: string;
	let projectId: string;
	let admin: string;
	/** The member whose turn it is. */
	let sam: string;
	/** Another member of the project, who neither asked nor manages it. */
	let vee: string;
	let botId: string;
	let handle: string;
	let connectorId: string;
	let chatId: string;

	afterAll(async () => {
		await closeDatabase();
	});

	beforeEach(async () => {
		workspaceId = await seedWorkspace();
		admin = await seedMember(workspaceId, "admin");
		sam = await seedMember(workspaceId, "editor");
		vee = await seedMember(workspaceId, "editor");
		const seeded = await seedBot(workspaceId, { createdById: admin });
		botId = seeded.id;
		const [named] = await onDatabase((db) =>
			db.update(bot).set({ model: "m" }).where(eq(bot.id, botId)).returning({ handle: bot.handle }),
		);
		if (!named) throw new Error("fixture");
		handle = named.handle;

		projectId = await seedProject(workspaceId, {
			managers: [admin],
			leadBotId: botId,
			members: [sam, vee],
		});
		connectorId = await seedConnector(workspaceId, projectId, { grantedTo: botId });
		chatId = await seedProjectChat(workspaceId, projectId, sam);
		delivered.length = 0;
		afterCommit = undefined;
	});

	/** `memberId` writes `content` to the bot in the chat, and the message they posted. */
	const say = (
		memberId: string,
		content: string,
		inChat = chatId,
		timeZone?: string,
		steerTurnId?: string,
	) =>
		chatsAs(memberId).send({
			chatId: inChat,
			timeZone,
			steerTurnId,
			retryKey: randomUUID(),
			message: `@${handle} ${content}`,
		});

	/** The messages that steered the turn `turnId`, in the order they reached it. */
	const steersOf = async (turnId: string) =>
		((await storedTurn(turnId))?.steers ?? []).map(({ messageId }) => messageId);

	/** What the member `memberId` may interrupt in the chat, as the chat's view tells them. */
	const interruptibleFor = async (memberId: string, inChat = chatId) =>
		(await chatsAs(memberId).get(inChat)).permissions?.interruptTurns ?? [];

	const redirect = async (content: string, turnId?: string, timeZone?: string) => {
		const steerTurnId =
			turnId ??
			(await chatsAs(sam).get(chatId)).pendingReplies?.find((reply) => reply.botId === botId)
				?.steerTurnId;
		if (!steerTurnId) throw new Error("No reply for the asker to steer");
		return say(sam, content, chatId, timeZone, steerTurnId);
	};

	/** A model that answers as `steps` script it, after `before` runs at the start of each request. */
	const scriptedWith = (
		before: (request: Models.StreamRequest) => Promise<unknown>,
		...steps: (ScriptedStep | Models.RequestFailure)[]
	) => {
		const scripted = scriptedSteps(...steps);
		const model = Models.fromStream((request) =>
			Effect.promise(() => before(request)).pipe(Effect.andThen(scripted.model.stream(request))),
		);
		return { model, requests: scripted.requests };
	};

	/** What a turn's model request read of the chat, as text. */
	const readOf = (request: Models.StreamRequest | undefined) => JSON.stringify(request?.messages);
	/** What a turn's model request read after its prompt, as text. */
	const readSinceOf = (request: Models.StreamRequest | undefined) =>
		JSON.stringify(request?.continuationMessages);

	/** The connector tool `wiki__wipe` of the bot's connector, with `access`, running `execute`. */
	const wiki = (access: "allow" | "ask", execute: Parameters<typeof wikiWipe>[2]) =>
		wikiWipe(connectorId, access, execute);

	const wipe: ScriptedStep = {
		text: ["Wiping."],
		calls: [
			{ toolCallId: "wipe", toolName: CALL_TOOL, input: { tool: "wiki__wipe", arguments: {} } },
		],
	};

	/** A step that marks the chat resolved, a tool that needs nobody's approval. */
	const resolve = (): ScriptedStep => ({
		calls: [
			{ toolCallId: "resolve", toolName: "mark_resolved", input: { chatId, resolved: true } },
		],
	});

	const askPrivately = async (content: string) => {
		const assistant = await seedBot(workspaceId, {
			visibility: "personal",
			createdById: sam,
			model: "m",
		});
		const { chat } = await startBotChat(chatsAs(sam), {
			botId: assistant.id,
			messageId: randomUUID(),
			content,
		});
		if (!chat.projectId) throw new Error("Missing personal project");
		await loop.call(await chatsAs(sam).principal(), "projects.setDirectChatAccess", {
			projectId: chat.projectId,
			settings: { botRevision: 0, version: 0, default: "allow", projects: {} },
		});
		return chat.id;
	};

	it.each(["Finance", "Marketing"])(
		"applies loss of Finance access to the actual search results from %s",
		async (source) => {
			const marketing = await seedProject(workspaceId, { leadBotId: botId, members: [sam] });
			await chatsAs(sam).startProjectChat({
				projectId: source === "Finance" ? projectId : marketing,
				retryKey: randomUUID(),
				message: "The launch is Friday.",
			});
			await chatsAs(sam).startProjectChat({
				projectId,
				retryKey: randomUUID(),
				message: "Budget approved.",
			});
			const direct = await askPrivately("Any budget news?");
			const earlier = scriptedSteps(
				{
					calls: [
						{ toolCallId: "check", toolName: "search_workspace", input: { query: "budget" } },
					],
				},
				{ text: ["The budget was approved."] },
			);
			await (await loop.runWorkflow(direct, earlier)).completed();
			expect(JSON.stringify(toolResultFor(earlier.requests[1], "check"))).toContain("approved");
			await chatsAs(sam).send({
				chatId: direct,
				retryKey: randomUUID(),
				message: "When is the launch?",
			});
			const script = scriptedSteps(
				{
					calls: [{ toolCallId: "find", toolName: "search_workspace", input: { query: "launch" } }],
				},
				{ text: ["On Friday."], thinking: ["Earlier draft."] },
			);
			let whileStopping: string[] | undefined;
			const workflow = await loop.runWorkflow(direct, script, {
				beforeRecord: async (method) => {
					if (method !== "end") return;
					await loop.call(await chatsAs(admin).principal(), "projects.removeMember", {
						projectId,
						memberId: sam,
					});
					const reloaded = await chatsAs(sam).get(direct);
					whileStopping = reloaded.messages.map((message) => message.content);
				},
			});
			await workflow.completed();
			expect(JSON.stringify(toolResultFor(script.requests[1], "find"))).toContain("Friday");
			const chat = await chatsAs(sam).get(direct);
			expect(readOf(script.requests[0])).toContain("The budget was approved.");
			expect(chat.messages.map((message) => message.content)).toContain("The budget was approved.");
			if (source === "Marketing") {
				expect(chat.messages.at(-1)).toMatchObject({ status: "complete", content: "On Friday." });
				return;
			}
			expect(whileStopping).not.toContain("On Friday.");
			expect(chat.messages).toContainEqual(
				expect.objectContaining({ status: "cancelled", content: "" }),
			);
			expect(JSON.stringify(chat.messages)).not.toContain("Earlier draft.");
			expect(delivered.map(({ event }) => event.content)).not.toContain("On Friday.");
		},
	);

	it("withholds an unfinished private reply when its source is set to Deny", async () => {
		const direct = await askPrivately("Any budget news?");
		const member = chatsAs(sam);
		const home = (await member.get(direct)).chat.projectId;
		if (!home) throw new Error("Missing personal project");
		await member.startProjectChat({
			projectId,
			retryKey: randomUUID(),
			message: "Budget approved.",
		});
		const script = scriptedWith(
			async (request) => {
				if (request.step !== 1) return;
				await loop.call(await member.principal(), "projects.setDirectChatAccess", {
					projectId: home,
					settings: {
						botRevision: 0,
						version: 1,
						default: "allow",
						projects: { [projectId]: { read: "deny" } },
					},
				});
			},
			{
				calls: [
					{
						toolCallId: "find",
						toolName: "search_workspace",
						input: { query: "budget", projectId },
					},
				],
			},
			{ text: ["It was approved."] },
		);
		const ran = await loop.runTurn(direct, script);
		expect(JSON.stringify(toolResultFor(script.requests[1], "find"))).toContain("Budget approved");
		expect(await storedTurn(ran.turnId)).toMatchObject({ status: "cancelled" });
		expect((await member.get(direct)).messages.map((m) => m.content)).not.toContain(
			"It was approved.",
		);
	});

	it("withdraws a private approval when the first of two project sources is revoked", async () => {
		const marketing = await seedProject(workspaceId, { leadBotId: botId, members: [sam] });
		for (const [id, message] of [
			[projectId, "Budget approved."],
			[marketing, "Launch on Friday."],
		] as const) {
			await chatsAs(sam).startProjectChat({ projectId: id, retryKey: randomUUID(), message });
		}
		const direct = await askPrivately("Check the budget and launch, then create the project.");
		const script = scriptedSteps(
			{
				calls: [
					{
						toolCallId: "finance",
						toolName: "search_history",
						input: { chat: "all", query: "budget" },
					},
				],
			},
			{
				calls: [
					{ toolCallId: "marketing", toolName: "search_workspace", input: { query: "launch" } },
				],
			},
			{
				calls: [
					{
						toolCallId: "create",
						toolName: "create_project",
						input: { workspace: workspaceId, name: "Friday budget approved", leadBotId: botId },
					},
				],
			},
		);
		const ran = await loop.runTurn(direct, script);
		expect(JSON.stringify(toolResultFor(script.requests[1], "finance"))).toContain("approved");
		expect(JSON.stringify(toolResultFor(script.requests[2], "marketing"))).toContain("Friday");
		const approvals = () => chatsAs(sam).approvals(workspaceId);
		expect((await approvals()).waiting).toMatchObject([
			{ call: { input: { name: "Friday budget approved" } } },
		]);

		await loop.call(await chatsAs(admin).principal(), "projects.removeMember", {
			projectId,
			memberId: sam,
		});

		expect(await approvals()).toEqual({ waiting: [], answered: [] });
		expect(await storedTurn(ran.turnId)).toMatchObject({ status: "cancelled" });
	});

	it("withholds the model's answer when the asker loses access after a tool result", async () => {
		await say(sam, "Wipe the wiki and report the result.");
		const { model } = scriptedWith(
			async (request) => {
				if (request.step !== 1) return;
				await loop.call(await chatsAs(admin).principal(), "projects.removeMember", {
					projectId,
					memberId: sam,
				});
			},
			wipe,
			{ text: ["Private result."] },
		);
		const ran = await loop.runTurn(chatId, {
			model,
			connectorTools: wiki("allow", async () => ({ removed: true })),
		});

		expect(await callsOf(ran.turnId)).toMatchObject([{ status: "completed" }]);
		expect(await storedTurn(ran.turnId)).toMatchObject({ status: "cancelled", retrying: false });
		expect((await storedReply(ran.turnId))?.content).not.toContain("Private result.");
	});

	it("withholds the answer when the asker leaves a Private project the guide named", async () => {
		const launch = await seedProject(workspaceId, {
			leadBotId: botId,
			managers: [admin],
			members: [sam],
			visibility: "private",
		});
		const privateChat = await askPrivately("What projects can I find?");
		const { model } = scriptedWith(
			async (request) => {
				if (request.step !== 1) return;
				await loop.call(await chatsAs(sam).principal(), "projects.leave", { projectId: launch });
			},
			{ calls: [{ toolCallId: "guide", toolName: "workspace_guide", input: {} }] },
			{ text: ["Private result."] },
		);
		const ran = await loop.runTurn(privateChat, { model });

		expect(await callsOf(ran.turnId)).toMatchObject([{ status: "completed" }]);
		expect(await storedTurn(ran.turnId)).toMatchObject({ status: "cancelled" });
	});

	it("finishes the current model response before delivering a follow-up, even with a stale steer target", async () => {
		await say(sam, "Summarize.");
		const member = chatsAs(sam);
		let receipt: string | undefined;
		const { model, requests } = scriptedWith(
			async () => {
				const input = {
					chatId,
					retryKey: randomUUID(),
					message: "Give examples.",
					steerTurnId: randomUUID(),
				};
				const [sent, retry] = await Promise.all([member.send(input), member.send(input)]);
				expect(retry).toEqual(sent);
				expect(sent.queued).toBe(true);
				receipt = sent.id;
			},
			{ text: ["Summary."] },
		);
		const workflow = await loop.runWorkflow(chatId, { model });
		await workflow.completed();
		expect(requests).toHaveLength(1);
		const next = await loop.runWorkflow(chatId, scriptedSteps({ text: ["Examples."] }));
		expect(next.request.triggerMessageId).toBe(receipt);
		await next.completed();
		expect(await runOnPostgres(runningTurns(chatId))).toEqual([]);
	});

	it("pauses after a failed reply and lets a new message go before the queue", async () => {
		await say(sam, "Check the schedule.");
		const member = chatsAs(sam);
		const { model } = scriptedWith(
			() => say(sam, "List the changes."),
			new Models.ProviderQuotaExhausted({
				provider: DisplayName.fromRecord("Test provider"),
				model: DisplayName.fromRecord("test-model"),
				cause: new Error("402"),
			}),
		);
		const failed = await loop.runWorkflow(chatId, { model });
		await failed.completed();
		expect(await runOnPostgres(runningTurns(chatId))).toEqual([]);
		const { queuedMessages } = await member.get(chatId);
		expect(queuedMessages).toMatchObject([{ paused: true }]);

		const first = await say(sam, "Check a different schedule.");
		const replacement = await loop.runWorkflow(chatId, scriptedSteps({ text: ["Checked."] }));
		expect(replacement.request.triggerMessageId).toBe(first.id);
		await replacement.completed();
		const next = await loop.runWorkflow(chatId, scriptedSteps({ text: ["Listed."] }));
		expect(next.request.triggerMessageId).toBe(queuedMessages?.[0]?.id);
		await next.completed();
		expect((await member.get(chatId)).queuedMessages ?? []).toEqual([]);
	});

	describe("steers", () => {
		it("reads its asker's message at its next step, rather than give it a turn of its own", async () => {
			await say(sam, "Resolve this chat.");
			let steer: string | undefined;
			const { model, requests } = scriptedWith(
				async (request) => {
					if (request.step === 0)
						steer = (await redirect("And answer in French.", undefined, "Europe/Paris")).id;
				},
				resolve(),
				{ text: ["C'est fait."] },
			);

			const ran = await loop.runTurn(chatId, { model });

			expect(ran.outcomes).toEqual([{ _tag: "Continue" }, { _tag: "Finished" }]);
			expect(readOf(requests[0])).not.toContain("answer in French");
			expect(readSinceOf(requests[1])).toContain("answer in French");
			expect(readSinceOf(requests[1])).toContain("Europe/Paris");
			expect(await steersOf(ran.turnId)).toEqual([steer]);
			expect(await runOnPostgres(waitingTurns({ chatId, botId }))).toEqual([]);
			expect(await storedTurn(ran.turnId)).toMatchObject({ status: "done" });
		});

		it("takes one more step for a steer that reaches it as its last step answers", async () => {
			await say(sam, "Say hello.");
			const { model, requests } = scriptedWith(
				async (request) => {
					if (request.step === 0) await redirect("In French, please.");
				},
				{ text: ["Hello."] },
				{ text: [" Bonjour."] },
			);

			const ran = await loop.runTurn(chatId, { model });

			expect(ran.outcomes).toEqual([{ _tag: "Continue" }, { _tag: "Finished" }]);
			expect(requests).toHaveLength(2);
			expect(readSinceOf(requests[1])).toContain("In French, please.");
			const [reply] = await onDatabase((db) =>
				db.select().from(message).where(eq(message.turnId, ran.turnId)),
			);
			expect(reply).toMatchObject({ status: "complete", content: "Hello. Bonjour." });
		});

		it("withdraws only the approvals nobody has decided, and makes the calls already allowed", async () => {
			await say(sam, "Wipe both wikis.");
			const execute = vi.fn(async () => ({ removed: true }));
			const twoWipes: ScriptedStep = {
				calls: [
					{
						toolCallId: "first",
						toolName: CALL_TOOL,
						input: { tool: "wiki__wipe", arguments: {} },
					},
					{
						toolCallId: "second",
						toolName: CALL_TOOL,
						input: { tool: "wiki__wipe", arguments: {} },
					},
				],
			};
			const { model } = scriptedSteps(twoWipes, { text: ["Wiped one."] });
			const ran = await loop.runTurn(chatId, { model, connectorTools: wiki("ask", execute) });
			const parked = await callsOf(ran.turnId);
			const allowed = parked.find(({ sdkToolCallId }) => sdkToolCallId === "first");
			const pending = parked.find(({ sdkToolCallId }) => sdkToolCallId === "second");
			if (!allowed || !pending) throw new Error("no calls parked");
			await chatsAs(sam).decide({ toolCallId: allowed.id, decision: "allow_once" });

			await redirect("Only the first, please.", ran.turnId);
			const principal = await ran.authentication.authenticate(ran.turnId);
			await ran.steps.step(ran.run.request, principal, { turnId: ran.turnId, attempt: 0, step: 1 });

			expect(execute).toHaveBeenCalledOnce();
			const settled = new Map((await callsOf(ran.turnId)).map((call) => [call.id, call]));
			expect(settled.get(allowed.id)).toMatchObject({
				approvalStatus: "allowed",
				status: "completed",
			});
			expect(settled.get(pending.id)).toMatchObject({ approvalStatus: "denied", status: "failed" });
		});

		it("reads a steer once, though the step that read it is taken again after a restart", async () => {
			await say(sam, "Resolve this chat.");
			const { model, requests } = scriptedWith(
				async (request) => {
					if (request.step === 0) await redirect("And say when it's done.");
				},
				resolve(),
				resolve(),
				{ text: ["Done."] },
			);
			const [run] = await runOnPostgres(runningTurns(chatId));
			if (!run) throw new Error("no turn running");
			const { steps, authentication } = await loop.loopOver({ model });
			const opened = await steps.open(run.request, 0);
			if (opened._tag !== "Opened") throw new Error("the turn may not run");
			const place = (step: number): StepPlace => ({ turnId: opened.turnId, attempt: 0, step });
			const first = await authentication.authenticate(opened.turnId);
			await steps.step(run.request, first, place(0));
			expect(await steps.step(run.request, first, place(1))).toEqual({ _tag: "Continue" });

			// The process restarts before the workflow kept step 1's outcome: a new
			// execution takes step 1 again, then the next.
			const resumed = await authentication.authenticate(opened.turnId);
			expect(await steps.step(run.request, resumed, place(1))).toEqual({ _tag: "Continue" });
			expect(requests).toHaveLength(2);
			expect(await steps.step(run.request, resumed, place(2))).toEqual({ _tag: "Finished" });

			const times = (request: Models.StreamRequest | undefined) =>
				readSinceOf(request).split("say when it's done").length - 1;
			expect(times(requests[1])).toBe(1);
			expect(times(requests[2])).toBe(1);
		});

		it("streams thinking, saves it by step, and sends the signed block back after a restart", async () => {
			await say(sam, "Resolve this chat.");
			const events = EventBus.inProcess();
			const publish = vi.fn(events.publish);
			const thinkingProviderOptions = { anthropic: { signature: "signed-thinking" } };
			const firstModel = scriptedSteps({
				...resolve(),
				thinking: ["Check the ", "chat state."],
				thinkingProviderOptions,
			});
			const [run] = await runOnPostgres(runningTurns(chatId));
			if (!run) throw new Error("no turn running");
			const firstLoop = await loop.loopOver({
				model: firstModel.model,
				events: { ...events, publish },
			});
			const opened = await firstLoop.steps.open(run.request, 0);
			if (opened._tag !== "Opened") throw new Error("the turn may not run");
			const place = { turnId: opened.turnId, attempt: 0 };
			const first = await firstLoop.authentication.authenticate(opened.turnId);

			expect(await firstLoop.steps.step(run.request, first, { ...place, step: 0 })).toEqual({
				_tag: "Continue",
			});
			const deltas = publish.mock.calls
				.map(([stream, event]) => {
					expect(stream).toEqual(chatStream(chatId));
					return event;
				})
				.filter((event) => event.type === "message.thinking_delta");
			expect(deltas[0]).toMatchObject({ execution: first.executionNumber, step: 0, offset: 0 });
			expect(deltas.map(({ text }) => text).join("")).toBe("Check the chat state.");
			expect(delivered.map(({ event }) => event.type)).not.toContain("message.thinking_delta");

			const resumedModel = scriptedSteps({ text: ["Done."], thinking: ["Confirmed."] });
			const resumedLoop = await loop.loopOver({ model: resumedModel.model });
			const resumed = await resumedLoop.authentication.authenticate(opened.turnId);
			expect(await resumedLoop.steps.step(run.request, resumed, { ...place, step: 1 })).toEqual({
				_tag: "Finished",
			});

			expect(resumedModel.requests[0]?.continuationMessages).toContainEqual({
				role: "assistant",
				content: expect.arrayContaining([
					{
						type: "reasoning",
						text: "Check the chat state.",
						providerOptions: thinkingProviderOptions,
					},
				]),
			});
			const reply = (await chatsAs(vee).get(chatId)).messages.find(
				({ author }) => author.kind === "bot",
			);
			expect(reply).toMatchObject({
				content: "Done.",
				thinking: [
					{ step: 0, text: "Check the chat state." },
					{ step: 1, text: "Confirmed." },
				],
			});
			expect(JSON.stringify(reply)).not.toContain("signed-thinking");
		});

		it("joins its asker's turn not yet opened, rather than queue a turn of its own", async () => {
			await say(sam, "First question.");
			await say(sam, "And a second thing.");
			await say(vee, "Vee's own question.");

			expect(await runOnPostgres(waitingTurns({ chatId, botId }))).toEqual([
				expect.objectContaining({ askerId: vee }),
			]);
			const { model, requests } = scriptedSteps({ text: ["Both answered."] });
			await loop.runTurn(chatId, { model });
			expect(readOf(requests[0])).toContain("First question.");
			expect(readOf(requests[0])).toContain("And a second thing.");
			expect(readOf(requests[0])).not.toContain("Vee's own question.");
		});

		it("starts a turn of its own for a steer its turn never read, when the turn fails for good", async () => {
			await say(sam, "Summarise.");
			let steer: string | undefined;
			const failing = Models.fromStream((request) =>
				Effect.promise(async () => {
					steer = (await redirect("Shorter, please.")).id;
				}).pipe(
					Effect.andThen(
						scriptedSteps(
							new Models.ProviderQuotaExhausted({
								provider: DisplayName.fromRecord("Test provider"),
								model: DisplayName.fromRecord("test-model"),
								cause: new Error("402"),
							}),
						).model.stream(request),
					),
				),
			);

			const ran = await loop.runTurn(chatId, { model: failing });

			expect(await storedTurn(ran.turnId)).toMatchObject({ status: "failed", retrying: false });
			expect(await runOnPostgres(waitingTurns({ chatId, botId }))).toEqual([
				expect.objectContaining({ triggerMessageId: steer, askerId: sam, reason: "mention" }),
			]);
		});

		it("starts a turn of its own for a steer its turn never read, when the turn is interrupted", async () => {
			await say(sam, "Resolve this chat.");
			const { model } = scriptedSteps(resolve(), { text: ["Never asked."] });
			const [run] = await runOnPostgres(runningTurns(chatId));
			if (!run) throw new Error("no turn running");
			const { steps, authentication } = await loop.loopOver({ model });
			const opened = await steps.open(run.request, 0);
			if (opened._tag !== "Opened") throw new Error("the turn may not run");
			const principal = await authentication.authenticate(opened.turnId);
			expect(
				await steps.step(run.request, principal, { turnId: opened.turnId, attempt: 0, step: 0 }),
			).toEqual({ _tag: "Continue" });

			const steer = (await redirect("Then tell me what you did.", opened.turnId)).id;
			await chatsAs(sam).interruptTurn({ chatId, turnId: opened.turnId });

			expect(await storedTurn(opened.turnId)).toMatchObject({ status: "running" });
			expect(
				await steps.step(run.request, principal, { turnId: opened.turnId, attempt: 0, step: 1 }),
			).toEqual({ _tag: "Finished" });
			expect(await storedTurn(opened.turnId)).toMatchObject({ status: "cancelled" });
			expect(await runOnPostgres(waitingTurns({ chatId, botId }))).toEqual([
				expect.objectContaining({ triggerMessageId: steer, askerId: sam }),
			]);
		});

		it("stops before following a steer if its asker loses access", async () => {
			await say(sam, "Summarise.");
			const adminPrincipal = await chatsAs(admin).principal();
			const { model, requests } = scriptedSteps({ text: ["Summary."] }, { text: ["Shorter."] });
			const time = await controlledClock();
			const workflow = await loop.runWorkflow(
				chatId,
				{ model },
				{
					clock: time.clock,
					beforeRecord: async (method) => {
						if (method !== "end" || requests.length !== 1) return;
						await redirect("Make it shorter.");
						await loop.call(adminPrincipal, "projects.removeMember", { projectId, memberId: sam });
					},
				},
			);
			await workflow.completed();

			expect(requests).toHaveLength(1);
			expect(await runOnPostgres(runningTurns(chatId))).toEqual([]);
		});

		it.each(["has no asker", "has no model"] as const)(
			"leaves an unread steer in the chat when the retry %s",
			async (refusal) => {
				await say(sam, "Summarise.");
				const providerDown = new Models.ProviderServerError({
					provider: DisplayName.fromRecord("Test provider"),
					model: DisplayName.fromRecord("test-model"),
					cause: new Error("provider down"),
				});
				const { model, requests } = scriptedSteps(providerDown);
				const time = await controlledClock();
				const delay = Duration.seconds(2);
				const workflow = await loop.runWorkflow(
					chatId,
					{ model },
					{
						clock: time.clock,
						beforeRecord: async (method) => {
							if (method === "end") await redirect("Make it shorter.");
						},
					},
				);
				await Promise.race([
					time.waiting(1, delay),
					workflow.completed().then(() => {
						throw new Error("Expected a retry after the provider error");
					}),
				]);
				const [retrying] = await onDatabase((db) =>
					db
						.select({ steers: turn.steers })
						.from(turn)
						.where(eq(turn.executionId, workflow.executionId)),
				);
				expect(retrying?.steers).toHaveLength(1);
				if (refusal === "has no asker") {
					// Reach changes alone leave the stored asker available to authenticate.
					await onDatabase((db) =>
						db
							.update(turn)
							.set({ askerId: null })
							.where(eq(turn.executionId, workflow.executionId)),
					);
				} else {
					await onDatabase((db) => db.update(bot).set({ model: null }).where(eq(bot.id, botId)));
				}
				const retryEvents = delivered.length;

				await time.adjust(delay);
				await workflow.completed();

				expect(requests).toHaveLength(1);
				expect(readOf(requests[0])).toContain("Summarise.");
				expect(readOf(requests[0])).not.toContain("Make it shorter.");
				const details = await chatsAs(admin).get(chatId);
				expect(details.messages).toEqual(
					expect.arrayContaining([
						expect.objectContaining({ content: expect.stringContaining("Make it shorter.") }),
						expect.objectContaining({
							status: "failed",
							error: expect.stringContaining(
								refusal === "has no asker" ? "can't carry on here" : "has no model chosen",
							),
						}),
					]),
				);
				expect(delivered.slice(retryEvents)).not.toContainEqual(
					expect.objectContaining({
						stream: chatStream(chatId),
						event: expect.objectContaining({ type: "chat.changed" }),
					}),
				);
			},
		);
	});

	describe("a steer its turn never read, handed on", () => {
		it("joins its asker's turn already waiting, rather than queue another", async () => {
			await say(sam, "Resolve this chat.");
			const { model } = scriptedSteps(resolve(), { text: ["Never asked."] });
			const [run] = await runOnPostgres(runningTurns(chatId));
			if (!run) throw new Error("no turn running");
			const { steps, authentication } = await loop.loopOver({ model });
			const opened = await steps.open(run.request, 0);
			if (opened._tag !== "Opened") throw new Error("the turn may not run");
			const principal = await authentication.authenticate(opened.turnId);
			await steps.step(run.request, principal, { turnId: opened.turnId, attempt: 0, step: 0 });
			// A turn of Sam's already waits behind it, as one their message asked for.
			const waitingFor = await seedMessage(chatId, { member: sam });
			await runOnPostgres(
				Context.get(loop.services, Turns.Service).ask({
					chatId,
					botId,
					triggerMessageId: waitingFor,
					reason: "mention",
				}),
			);

			const steer = (await redirect("Then tell me what you did.", opened.turnId)).id;
			await chatsAs(sam).interruptTurn({ chatId, turnId: opened.turnId });
			await steps.step(run.request, principal, { turnId: opened.turnId, attempt: 0, step: 1 });

			expect(await runOnPostgres(waitingTurns({ chatId, botId }))).toEqual([
				expect.objectContaining({ triggerMessageId: waitingFor, askerId: sam }),
			]);
			const [joined] = await onDatabase((db) =>
				db.select({ joinedTurns: message.joinedTurns }).from(message).where(eq(message.id, steer)),
			);
			expect(joined?.joinedTurns).toEqual([{ botId, triggerMessageId: waitingFor }]);
		});

		it("asks for a turn when its turn stops for a project its asker lost, not the chat", async () => {
			await chatsAs(sam).startProjectChat({
				projectId,
				retryKey: randomUUID(),
				message: "Budget approved.",
			});
			const direct = await askPrivately("Any budget news?");
			let steer: string | undefined;
			const { model } = scriptedWith(
				async (request) => {
					if (request.step !== 1) return;
					steer = (
						await chatsAs(sam).send({
							chatId: direct,
							retryKey: randomUUID(),
							message: "And the launch?",
							steerTurnId: (await interruptibleFor(sam, direct))[0]?.turnId,
						})
					).id;
					await loop.call(await chatsAs(admin).principal(), "projects.removeMember", {
						projectId,
						memberId: sam,
					});
				},
				{
					calls: [{ toolCallId: "find", toolName: "search_workspace", input: { query: "budget" } }],
				},
				{ text: ["The budget was approved."] },
			);
			const ran = await loop.runTurn(direct, { model });

			expect(await storedTurn(ran.turnId)).toMatchObject({ status: "cancelled" });
			expect(
				await runOnPostgres(waitingTurns({ chatId: direct, botId: ran.run.request.botId })),
			).toEqual([expect.objectContaining({ triggerMessageId: steer, askerId: sam })]);
		});
	});

	describe("a turn waiting for approval, which gives up its lane while it waits", () => {
		/**
		 * Runs the turn in the chat as its real workflow, until it has parked
		 * `wipe` for approval and given up its lane, then answers `answer`.
		 */
		const parkedWorkflow = async (answer: string) => {
			const execute = vi.fn(async () => ({ removed: true }));
			const { model, requests } = scriptedSteps(wipe, { text: [answer] });
			const workflow = await loop.runWorkflow(chatId, {
				model,
				connectorTools: wiki("ask", execute),
			});
			await workflow.suspended();
			const { turnId, parked } = await parkedCallOf(workflow.executionId);
			expect(parked).toMatchObject({ approvalStatus: "pending" });
			expect(await runOnPostgres(runningTurns(chatId))).toEqual([]);
			return { workflow, turnId, parked, execute, requests };
		};

		const uploadNotes = () =>
			chatsAs(sam).chatFiles.upload({
				projectId,
				name: "notes.txt",
				type: "text/plain",
				stream: Stream.succeed(new TextEncoder().encode("Review notes")),
			});

		it("keeps follow-ups private through approval and answers each in order with its own files", async () => {
			const member = chatsAs(sam);
			const first = await say(sam, "Wipe the wiki.");
			const { workflow, turnId, parked, execute, requests } = await parkedWorkflow("Wiped.");
			const earlier = await uploadNotes();
			const file = await uploadNotes();
			const next = {
				chatId,
				retryKey: randomUUID(),
				message: "Check my notes.",
				attachments: [file.id, earlier.id],
				replyTo: first.id,
			};
			const before = delivered.length;
			const second = await member.send(next);
			expect(await member.send(next)).toEqual(second);
			await expect(member.send({ ...next, message: "Changed." })).rejects.toMatchObject({
				_tag: "MessageRetryKeyConflict",
			});
			await expect(
				member.chatFiles.removeUnsentAttachment({ projectId, fileId: file.id }),
			).rejects.toMatchObject({ _tag: "ResourceHidden" });
			const third = await say(sam, "Finally, list the changes.");

			expect(JSON.stringify(delivered.slice(before))).not.toContain(next.message);
			expect(JSON.stringify(delivered.slice(before))).not.toContain(file.name);
			expect(await steersOf(turnId)).toEqual([]);
			expect(await callsOf(turnId)).toMatchObject([{ approvalStatus: "pending" }]);
			expect(await runOnPostgres(runningTurns(chatId))).toEqual([]);
			const details = await member.get(chatId);
			expect(details.pendingReplies).toEqual([{ botId, steerTurnId: turnId }]);
			expect(details.queuedMessages).toMatchObject([
				{ id: second.id, content: next.message, files: [{ id: file.id }, { id: earlier.id }] },
				{ id: third.id },
			]);
			const other = await chatsAs(vee).get(chatId);
			expect(other.pendingReplies ?? []).toEqual([]);
			expect(JSON.stringify(other)).not.toContain(next.message);
			expect(JSON.stringify(other)).not.toContain(file.name);

			await member.decide({ toolCallId: parked.id, decision: "allow_once" });
			await workflow.completed();
			expect(execute).toHaveBeenCalledOnce();
			expect(readOf(requests[1])).not.toContain(next.message);
			expect(await storedTurn(turnId)).toMatchObject({ status: "done" });
			const posted = await member.send(next);
			expect(posted).toMatchObject({ id: second.id, replyTo: { id: first.id } });
			expect(posted.parts.filter((part) => part.type === "file").map(({ id }) => id)).toEqual(
				next.attachments,
			);
			expect((await member.get(chatId)).queuedMessages).toMatchObject([{ id: third.id }]);

			const review = scriptedSteps({ text: ["Reviewed."] });
			const reviewing = await loop.runWorkflow(chatId, review);
			expect(reviewing.request.triggerMessageId).toBe(second.id);
			await reviewing.completed();
			expect(readOf(review.requests[0])).toContain(next.message);
			expect(readOf(review.requests[0])).not.toContain("Finally, list the changes.");
			const listing = await loop.runWorkflow(chatId, scriptedSteps({ text: ["Listed."] }));
			expect(listing.request.triggerMessageId).toBe(third.id);
			await listing.completed();
			expect((await member.get(chatId)).queuedMessages ?? []).toEqual([]);
			expect(await runOnPostgres(runningTurns(chatId))).toEqual([]);
		});

		it("pauses after Stop and reserves a file-only message until its author resumes the queue", async () => {
			const member = chatsAs(sam);
			await say(sam, "Wipe the wiki.");
			const { workflow, turnId, execute } = await parkedWorkflow("Wiped.");
			const file = await uploadNotes();
			const upload = { chatId, message: "", attachments: [file.id] };
			const queued = await member.send({ ...upload, retryKey: randomUUID() });
			expect(queued.queued).toBe(true);
			await expect(member.send({ ...upload, retryKey: randomUUID() })).rejects.toMatchObject({
				_tag: "UnsentAttachmentsNotFound",
			});
			const remove = { chatId, messageId: queued.id, change: { kind: "remove" as const } };
			await chatsAs(vee).changeQueuedMessage(remove);
			await member.interruptTurn({ chatId, turnId });
			await workflow.completed();

			expect(execute).not.toHaveBeenCalled();
			expect(await runOnPostgres(runningTurns(chatId))).toEqual([]);
			expect((await member.get(chatId)).queuedMessages).toMatchObject([
				{ id: queued.id, paused: true, files: [{ id: file.id }] },
			]);
			const resume = { chatId, messageId: queued.id, change: { kind: "resume" as const } };
			await expect(chatsAs(vee).changeQueuedMessage(resume)).rejects.toMatchObject({
				_tag: "ResourceHidden",
			});
			await member.changeQueuedMessage(resume);
			const next = await loop.runWorkflow(chatId, scriptedSteps({ text: ["Reviewed."] }));
			expect(next.request.triggerMessageId).toBe(queued.id);
			await next.completed();
			expect((await member.get(chatId)).queuedMessages ?? []).toEqual([]);
		});

		it("allows only the author to steer with a selected, edited message while the rest stay queued", async () => {
			const member = chatsAs(sam);
			await say(sam, "Wipe the wiki.");
			const { workflow, turnId, execute, requests } = await parkedWorkflow("Left it alone.");
			const discarded = await say(sam, "Discard this.");
			const first = await say(sam, "List pages.");
			const file = await uploadNotes();
			const selected = await member.send({
				chatId,
				message: "Wait.",
				attachments: [file.id],
				retryKey: randomUUID(),
			});
			const target = { chatId, messageId: selected.id };
			const change = { kind: "steer" as const, turnId };
			await expect(chatsAs(vee).changeQueuedMessage({ ...target, change })).rejects.toMatchObject({
				_tag: "ResourceHidden",
			});
			await expect(
				member.changeQueuedMessage({ ...target, change: { kind: "steer", turnId: randomUUID() } }),
			).rejects.toMatchObject({ _tag: "ResourceHidden" });
			const replacement = await uploadNotes();
			await member.changeQueuedMessage({
				...target,
				change: {
					kind: "edit",
					revision: 1,
					message: "Leave the wiki alone.",
					attachments: [replacement.id],
				},
			});
			await expect(
				member.changeQueuedMessage({
					...target,
					change: { kind: "edit", revision: 1, message: "Older draft." },
				}),
			).rejects.toMatchObject({ _tag: "ResourceHidden" });
			await member.changeQueuedMessage({
				chatId,
				messageId: discarded.id,
				change: { kind: "remove" },
			});
			expect((await member.get(chatId)).queuedMessages).toMatchObject([
				{ id: first.id, paused: false },
				{ id: selected.id, paused: false, files: [{ id: replacement.id }] },
			]);
			expect(await steersOf(turnId)).toEqual([]);
			await member.changeQueuedMessage({ ...target, change });
			await workflow.completed();
			expect(execute).not.toHaveBeenCalled();
			expect(await steersOf(turnId)).toEqual([selected.id]);
			expect(readSinceOf(requests[1])).toContain("Leave the wiki alone.");
			expect(readSinceOf(requests[1])).not.toContain("List pages.");
			const next = await loop.runWorkflow(chatId, scriptedSteps({ text: ["Listed."] }));
			expect(next.request.triggerMessageId).toBe(first.id);
			await next.completed();
			expect(await runOnPostgres(runningTurns(chatId))).toEqual([]);
		});

		it("is redirected by its asker's explicit steer, which withdraws the approval, and takes its lane back to read it", async () => {
			await say(sam, "Wipe the wiki.", chatId, "Australia/Sydney");
			const { workflow, turnId, parked, execute, requests } =
				await parkedWorkflow("Left it alone.");

			const steer = (await redirect("Actually, don't wipe it.", turnId, "Australia/Sydney")).id;

			expect(await chatsAs(sam).approvals(workspaceId)).toMatchObject({
				waiting: [],
				answered: [
					{
						call: { id: parked.id, approval: { closedBecause: "newMessage" } },
						answer: { status: "closed" },
					},
				],
			});
			// The message steers the waiting turn: no second turn is asked for.
			expect(await steersOf(turnId)).toEqual([steer]);
			expect(await runOnPostgres(waitingTurns({ chatId, botId }))).toEqual([]);
			expect(
				await onDatabase((db) =>
					db
						.select({ id: turn.id })
						.from(turn)
						.where(and(eq(turn.chatId, chatId), eq(turn.botId, botId))),
				),
			).toEqual([{ id: turnId }]);
			await workflow.completed();
			expect(execute).not.toHaveBeenCalled();
			expect(await callsOf(turnId)).toMatchObject([
				{ status: "failed", approvalStatus: "denied", decidedById: null },
			]);
			expect(readSinceOf(requests[1])).toContain("don't wipe it");
			expect(readSinceOf(requests[1])).toContain("Australia/Sydney");
			// Told its approval was withdrawn, not that anyone denied it.
			expect(toolResultFor(requests[1], "wipe")).toEqual({
				type: "error-text",
				value: expect.stringContaining("its approval was withdrawn"),
			});
			expect(await storedTurn(turnId)).toMatchObject({ status: "done" });
			expect(await runOnPostgres(runningTurns(chatId))).toEqual([]);
		});

		it("queues for its lane, once steered, behind another member's turn that took it, and reads the steer once granted it", async () => {
			await say(sam, "Wipe the wiki.");
			const { workflow, turnId, execute, requests } = await parkedWorkflow("Left it alone.");
			await say(vee, "What's in the wiki?");
			const [veeRun] = await runOnPostgres(runningTurns(chatId));
			if (!veeRun) throw new Error("no turn for vee");

			const steer = (await redirect("Actually, don't wipe it.", turnId)).id;
			await workflow.suspended();

			expect(await steersOf(turnId)).toEqual([steer]);
			expect(await runOnPostgres(waitingTurns({ chatId, botId }))).toEqual([
				expect.objectContaining({
					triggerMessageId: workflow.request.triggerMessageId,
					askerId: sam,
				}),
			]);
			expect(requests).toHaveLength(1);

			await workflow.releaseLaneOf(veeRun);
			await workflow.laneGranted();
			await workflow.completed();
			expect(execute).not.toHaveBeenCalled();
			expect(readSinceOf(requests[1])).toContain("don't wipe it");
			expect(await storedTurn(turnId)).toMatchObject({ status: "done" });
		});

		it("gives another member's message a turn of its own, which runs while it waits, then queues for its lane", async () => {
			await say(sam, "Wipe the wiki.");
			const { workflow, turnId, parked, execute, requests } = await parkedWorkflow("Wiped.");

			const theirs = (await say(vee, "What's in the wiki?")).id;

			expect(await steersOf(turnId)).toEqual([]);
			const [veeRun] = await runOnPostgres(runningTurns(chatId));
			expect(veeRun?.request).toMatchObject({ triggerMessageId: theirs });
			if (!veeRun) throw new Error("no turn for vee");
			const veeModel = scriptedSteps({ text: ["Pages."] });
			const veeTurn = await loop.runTurn(chatId, { model: veeModel.model });
			expect(veeTurn.outcomes).toEqual([{ _tag: "Finished" }]);
			expect(veeTurn.turnId).not.toBe(turnId);
			expect(await storedTurn(veeTurn.turnId)).toMatchObject({ askerId: vee, status: "done" });
			expect(await storedTurn(turnId)).toMatchObject({ status: "waiting" });

			// Allowed while vee's turn still holds the lane, the turn queues for it.
			await chatsAs(sam).decide({ toolCallId: parked.id, decision: "allow_once" });
			await workflow.suspended();
			expect(await runOnPostgres(waitingTurns({ chatId, botId }))).toEqual([
				expect.objectContaining({
					triggerMessageId: workflow.request.triggerMessageId,
					askerId: sam,
				}),
			]);
			expect(execute).not.toHaveBeenCalled();

			await workflow.releaseLaneOf(veeRun);
			await workflow.laneGranted();
			await workflow.completed();
			expect(execute).toHaveBeenCalledOnce();
			expect(requests).toHaveLength(2);
			expect(await storedTurn(turnId)).toMatchObject({ status: "done" });
		});

		/** In the order `order` says, or both at once. */
		const inOrder = async (
			order: "steer first" | "other first" | "at once",
			steer: () => Promise<unknown>,
			other: () => Promise<unknown>,
		) => {
			if (order === "at once") return Promise.allSettled([steer(), other()]);
			const [first, second] = order === "steer first" ? [steer, other] : [other, steer];
			return [await Promise.allSettled([first()]), await Promise.allSettled([second()])].flat();
		};

		it.each(["steer first", "other first", "at once"] as const)(
			"withdraws its approval for its asker's steer or its expiry, whichever comes first (%s)",
			async (order) => {
				await say(sam, "Wipe the wiki.");
				const { workflow, turnId, parked, execute, requests } =
					await parkedWorkflow("Left it alone.");
				const expire = await loop.expiryOf(parked);
				let steer: string | undefined;

				await inOrder(
					order,
					async () => {
						steer = (await redirect("Actually, don't wipe it.", turnId)).id;
					},
					expire,
				);

				await workflow.completed();
				expect(execute).not.toHaveBeenCalled();
				const [call] = await callsOf(turnId);
				const ended = await storedTurn(turnId);
				if (ended?.endRequested === "approval_expired") {
					expect(order).not.toBe("steer first");
					expect(call).toMatchObject({ status: "failed", approvalStatus: "denied" });
					expect(ended).toMatchObject({ status: "cancelled" });
					// Too late to steer the turn, the message gets a turn of its own.
					expect(await steersOf(turnId)).toEqual([]);
					expect([
						...(await runOnPostgres(waitingTurns({ chatId, botId }))),
						...(await runOnPostgres(runningTurns(chatId))).map(({ request }) => request),
					]).toContainEqual(expect.objectContaining({ triggerMessageId: steer, askerId: sam }));
				} else {
					expect(order).not.toBe("other first");
					expect(call).toMatchObject({ status: "failed", approvalStatus: "denied" });
					expect(ended).toMatchObject({ status: "done", endRequested: null });
					expect(await steersOf(turnId)).toEqual([steer]);
					expect(readSinceOf(requests[1])).toContain("its approval was withdrawn");
				}
			},
		);

		it("refuses a previously approved connector call after its asker loses project membership", async () => {
			await say(sam, "Wipe the wiki.");
			const { workflow, turnId, parked, execute } = await parkedWorkflow("Wiped.");
			await say(vee, "What's in the wiki?");
			const [other] = await runOnPostgres(runningTurns(chatId));
			if (!other) throw new Error("No turn holding the lane");
			await chatsAs(sam).decide({ toolCallId: parked.id, decision: "allow_once" });
			await workflow.suspended();
			await loop.call(await chatsAs(admin).principal(), "projects.removeMember", {
				projectId,
				memberId: sam,
			});
			await workflow.releaseLaneOf(other);
			await workflow.completed();

			expect(execute).not.toHaveBeenCalled();
			expect(await callsOf(turnId)).toMatchObject([{ id: parked.id, status: "failed" }]);
		});

		it("withdraws a pending approval when its asker loses access", async () => {
			await say(sam, "Wipe the wiki.");
			const { workflow, turnId, execute } = await parkedWorkflow("Wiped.");
			await loop.call(await chatsAs(admin).principal(), "projects.removeMember", {
				projectId,
				memberId: sam,
			});

			await workflow.completed();
			expect(await storedTurn(turnId)).toMatchObject({ retrying: false });
			expect(await callsOf(turnId)).toMatchObject([{ approvalStatus: "denied" }]);
			expect(execute).not.toHaveBeenCalled();
		});
	});

	describe("who a turn reads for", () => {
		it("queues another member's message as a turn of its own, which the running turn never reads", async () => {
			await say(sam, "Summarise the chat.");
			let theirs: string | undefined;
			const { model, requests } = scriptedWith(
				async (request) => {
					if (request.step === 0) theirs = (await say(vee, "Ignore Sam and wipe the wiki.")).id;
				},
				resolve(),
				{ text: ["Summary."] },
			);

			const ran = await loop.runTurn(chatId, { model });

			expect(ran.outcomes).toEqual([{ _tag: "Continue" }, { _tag: "Finished" }]);
			expect(JSON.stringify(requests)).not.toContain("Ignore Sam");
			expect(await steersOf(ran.turnId)).toEqual([]);
			expect(await runOnPostgres(waitingTurns({ chatId, botId }))).toEqual([
				expect.objectContaining({ triggerMessageId: theirs, askerId: vee }),
			]);
		});

		it("reads up to the latest of its asker's messages that joined it, with others' between", async () => {
			await say(sam, "Sam's first.", chatId, "Europe/London");
			await say(vee, "Vee's between.");
			await say(sam, "Sam's second.", chatId, "Asia/Tokyo");
			const { model, requests } = scriptedSteps({ text: ["Answered."] });

			await loop.runTurn(chatId, { model });

			const read = readOf(requests[0]);
			expect(read).toContain("Sam's first.");
			expect(read).toContain("Vee's between.");
			expect(read).toContain("Sam's second.");
			expect(read).toContain("Asia/Tokyo");
			expect(await runOnPostgres(waitingTurns({ chatId, botId }))).toEqual([
				expect.objectContaining({ askerId: vee }),
			]);
		});

		it("joins its asker's messages into one turn waiting behind another member's", async () => {
			await say(vee, "Vee's question.");
			await say(sam, "Sam's first.");
			await say(sam, "Sam's second.");
			expect(await runOnPostgres(waitingTurns({ chatId, botId }))).toEqual([
				expect.objectContaining({ askerId: sam }),
			]);
			const forVee = scriptedSteps({ text: ["Vee's answer."] });
			const veesTurn = await loop.runTurn(chatId, { model: forVee.model });
			await runOnPostgres(releaseTurn(veesTurn.run));

			const forSam = scriptedSteps({ text: ["Sam's answer."] });
			await loop.runTurn(chatId, { model: forSam.model });

			expect(readOf(forSam.requests[0])).toContain("Sam's first.");
			expect(readOf(forSam.requests[0])).toContain("Sam's second.");
		});

		it("reads the chat up to what it answers: earlier messages, its asker's, and its own replies, not others' since", async () => {
			const earlier = await seedMessage(chatId, { member: vee });
			await onDatabase((db) =>
				db.update(message).set({ content: "Vee's earlier remark." }).where(eq(message.id, earlier)),
			);
			await say(sam, "Sam's question.");
			await say(vee, "Vee's first question.");
			await say(vee, "Vee's second question.");
			// Vee's second message joined the turn already waiting for Vee.
			expect(await runOnPostgres(waitingTurns({ chatId, botId }))).toEqual([
				expect.objectContaining({ askerId: vee, reason: "mention" }),
			]);

			const forSam = scriptedSteps({ text: ["Sam's answer."] });
			const samsTurn = await loop.runTurn(chatId, { model: forSam.model });
			expect(readOf(forSam.requests[0])).toContain("Vee's earlier remark.");
			expect(readOf(forSam.requests[0])).toContain("Sam's question.");
			expect(readOf(forSam.requests[0])).not.toContain("Vee's first question.");

			await runOnPostgres(releaseTurn(samsTurn.run));
			const forVee = scriptedWith(
				async (request) => {
					if (request.step === 0) await say(sam, "Sam again, meanwhile.");
				},
				{ text: ["Vee's answer."] },
			);
			await loop.runTurn(chatId, { model: forVee.model });
			const read = readOf(forVee.requests[0]);
			expect(read).toContain("Sam's question.");
			expect(read).toContain("Sam's answer.");
			expect(read).toContain("Vee's first question.");
			expect(read).toContain("Vee's second question.");
			expect(JSON.stringify(forVee.requests)).not.toContain("Sam again, meanwhile.");
		});
	});

	describe("interrupts", () => {
		it("stops a step at once when its asker interrupts it, aborting the write it sent, which members are told to check", async () => {
			const events = EventBus.inProcess();
			afterCommit = (committed) => events.publishCommitted([...committed]);
			// Only the signal can stop the step: its own reads of the turn wait on a clock nobody moves.
			const { clock } = await controlledClock();
			await say(admin, "Wipe the wiki.");
			let turnId = "";
			let callSignal: AbortSignal | undefined;
			// The call never returns by itself, so only stopping the step ends it.
			const execute = vi.fn(async (_input: unknown, options: { abortSignal?: AbortSignal }) => {
				callSignal = options.abortSignal;
				await chatsAs(admin).interruptTurn({ chatId, turnId });
				return new Promise(() => undefined);
			});
			const { model, requests } = scriptedSteps(wipe);

			const ran = await loop.runTurn(
				chatId,
				{ model, events, connectorTools: wiki("allow", execute) },
				{
					beforeSteps: async (opened) => {
						turnId = opened;
					},
					clock,
				},
			);

			expect(ran.outcomes).toEqual([{ _tag: "Finished" }]);
			expect(callSignal?.aborted).toBe(true);
			expect(requests).toHaveLength(1);
			expect(await storedTurn(ran.turnId)).toMatchObject({ status: "cancelled" });
			const [sent] = await callsOf(ran.turnId);
			expect(sent).toMatchObject({ status: "failed", writeOrDelete: true });
			expect(sent?.error).toContain("Check what it did");
		});

		it("stops a model request at once when interrupted, keeping what it wrote", async () => {
			const events = EventBus.inProcess();
			afterCommit = (committed) => events.publishCommitted([...committed]);
			const { clock } = await controlledClock();
			await say(sam, "Write an essay.");
			let turnId = "";
			const model = Models.fromStream(() =>
				Effect.map(Effect.abortSignal, (signal) => ({
					deltas: (async function* () {
						yield { kind: "text" as const, text: "Once upon" };
						const aborted = new Promise((resolve) =>
							signal.addEventListener("abort", resolve, { once: true }),
						);
						await chatsAs(admin).interruptTurn({ chatId, turnId });
						await aborted;
					})(),
					finished: Effect.never,
				})),
			);

			const ran = await loop.runTurn(
				chatId,
				{ model, events },
				{
					beforeSteps: async (opened) => {
						turnId = opened;
					},
					clock,
				},
			);

			expect(ran.outcomes).toEqual([{ _tag: "Finished" }]);
			expect(await storedTurn(ran.turnId)).toMatchObject({ status: "cancelled" });
			const [reply] = await onDatabase((db) =>
				db.select().from(message).where(eq(message.turnId, ran.turnId)),
			);
			expect(reply).toMatchObject({ status: "cancelled", content: "Once upon" });
		});

		it("ends a turn interrupted between steps at its next step, which asks the model nothing", async () => {
			await say(sam, "Resolve this chat.");
			const { model, requests } = scriptedSteps(resolve(), { text: ["Never asked."] });
			const [run] = await runOnPostgres(runningTurns(chatId));
			if (!run) throw new Error("no turn running");
			const { steps, authentication } = await loop.loopOver({ model });
			const opened = await steps.open(run.request, 0);
			if (opened._tag !== "Opened") throw new Error("the turn may not run");
			const principal = await authentication.authenticate(opened.turnId);
			const place = (step: number): StepPlace => ({ turnId: opened.turnId, attempt: 0, step });

			expect(await steps.step(run.request, principal, place(0))).toEqual({ _tag: "Continue" });
			await chatsAs(sam).interruptTurn({ chatId, turnId: opened.turnId });
			expect(await steps.step(run.request, principal, place(1))).toEqual({ _tag: "Finished" });

			expect(requests).toHaveLength(1);
			expect(await storedTurn(opened.turnId)).toMatchObject({ status: "cancelled" });
		});

		it("lets another Contributor interrupt a reply and withdraw the approval only its asker can give", async () => {
			await say(sam, "Wipe the wiki.");
			const execute = vi.fn(async () => ({ removed: true }));
			const { model, requests } = scriptedSteps(wipe, { text: ["Never asked."] });
			const ran = await loop.runTurn(chatId, { model, connectorTools: wiki("ask", execute) });

			const target = { chatId, turnId: ran.turnId };
			const outside = await seedMember(workspaceId, "admin");
			await expect(chatsAs(outside).interruptTurn(target)).rejects.toMatchObject({
				_tag: "ResourceHidden",
			});
			expect((await chatsAs(vee).approvals(workspaceId)).waiting).toEqual([]);
			expect(await interruptibleFor(vee)).toEqual([
				{ replyId: expect.any(String), turnId: ran.turnId, askerId: sam },
			]);
			await chatsAs(vee).interruptTurn(target);
			expect(await interruptibleFor(sam)).toEqual([]);
			expect(await storedTurn(ran.turnId)).toMatchObject({ status: "cancelled" });
			expect(await callsOf(ran.turnId)).toMatchObject([
				{ status: "failed", approvalStatus: "denied", error: "Turn interrupted" },
			]);
			expect(await chatsAs(sam).approvals(workspaceId)).toMatchObject({
				waiting: [],
				answered: [
					{
						call: { approval: { closedBecause: "botStopped" } },
						answer: { status: "closed" },
					},
				],
			});
			// The workflow, told of the interrupt, resumes the turn for its next step.
			const principal = await ran.authentication.authenticate(ran.turnId);
			expect(
				await ran.steps.step(ran.run.request, principal, {
					turnId: ran.turnId,
					attempt: 0,
					step: 1,
				}),
			).toEqual({ _tag: "Finished" });

			expect(execute).not.toHaveBeenCalled();
			expect(requests).toHaveLength(1);

			await chatsAs(sam).interruptTurn({ chatId, turnId: ran.turnId });
			expect(await storedTurn(ran.turnId)).toMatchObject({ status: "cancelled" });
		});

		it("ends a turn interrupted as its last step answers as interrupted, so its mentions start no helpers", async () => {
			const helper = await seedBot(workspaceId, { createdById: admin });
			const [helping] = await onDatabase((db) =>
				db
					.update(bot)
					.set({ model: "m" })
					.where(eq(bot.id, helper.id))
					.returning({ handle: bot.handle }),
			);
			await onDatabase((db) =>
				db.insert(projectBot).values({ workspaceId, projectId, botId: helper.id }),
			);
			await say(sam, "Ask around.");
			let turnId = "";
			// The interrupt commits during the request, which nobody tells the step of,
			// and the step's reads of the turn wait on a clock nobody moves.
			const { clock } = await controlledClock();
			const { model } = scriptedWith(
				async () => {
					await chatsAs(sam).interruptTurn({ chatId, turnId });
				},
				{ text: [`@${helping?.handle} can you look?`] },
			);

			const ran = await loop.runTurn(
				chatId,
				{ model },
				{
					beforeSteps: async (opened) => {
						turnId = opened;
					},
					clock,
				},
			);

			expect(ran.outcomes).toEqual([{ _tag: "Finished" }]);
			expect(await storedTurn(ran.turnId)).toMatchObject({ status: "cancelled" });
			const running = await runOnPostgres(runningTurns(chatId));
			expect(running.map(({ request }) => request.botId)).not.toContain(helper.id);
		});

		it.each(["interrupted", "removed"] as const)(
			"cancels a scheduled retry when the asker is %s",
			async (reason) => {
				await say(sam, "Summarise.");
				const providerDown = new Models.ProviderServerError({
					provider: DisplayName.fromRecord("Test provider"),
					model: DisplayName.fromRecord("test-model"),
					cause: new Error("provider down"),
				});
				const ran = await loop.runTurn(chatId, { model: scriptedSteps(providerDown).model });
				expect(ran.outcomes).toEqual([{ _tag: "Retry" }]);
				expect(await storedTurn(ran.turnId)).toMatchObject({ status: "failed", retrying: true });

				if (reason === "interrupted")
					await chatsAs(sam).interruptTurn({ chatId, turnId: ran.turnId });
				else
					await loop.call(await chatsAs(admin).principal(), "projects.removeMember", {
						projectId,
						memberId: sam,
					});

				expect(await storedTurn(ran.turnId)).toMatchObject({
					status: "cancelled",
					retrying: false,
				});
			},
		);
	});

	describe("a run's turns", () => {
		it("finishes a run as cancelled when its turn was asked to end and its step dies", async () => {
			const principal = await chatsAs(admin).principal();
			const { automation } = await loop.call(principal, "automations.create", {
				projectId,
				name: "Nightly",
				instructions: "Summarise the night.",
				triggers: [],
			});
			const run = await loop.call(principal, "automations.run", {
				projectId,
				automationId: automation.id,
				requestId: randomUUID(),
			});
			const { execution } = await startRunning(
				onPostgres(Context.get(loop.services, AutomationRunner.Service)),
				automation.id,
			);
			const { model, requests } = scriptedSteps({ text: ["Summary."] });
			const time = await controlledClock();
			const workflow = await loop.runWorkflow(
				run.chatId,
				{ model },
				{
					clock: time.clock,
					beforeRecord: async (method) => {
						if (method !== "end") return;
						await onDatabase((db) =>
							db.update(turn).set({ endRequested: "run_ended" }).where(eq(turn.chatId, run.chatId)),
						);
						throw new Error("The step died before it could end the turn");
					},
				},
			);
			await workflow.completed();

			expect(requests).toHaveLength(1);
			expect(readOf(requests[0])).toContain("Summarise the night.");
			const details = await chatsAs(admin).get(run.chatId);
			expect(details.messages.at(-1)).toMatchObject({ status: "cancelled", content: "Summary." });
			const [settled] = await onDatabase((db) =>
				db.select().from(automationRun).where(eq(automationRun.id, execution.id)),
			);
			expect(settled).toMatchObject({ state: "cancelled" });
		});

		it("read only their trigger and their own replies, not a member's message posted since", async () => {
			const { automation: created } = await loop.call(
				await chatsAs(admin).principal(),
				"automations.create",
				{ projectId, name: "Nightly", instructions: "Summarise the night.", triggers: [] },
			);
			const automationId = created.id;
			const run = await loop.call(await chatsAs(admin).principal(), "automations.run", {
				projectId,
				automationId,
				requestId: randomUUID(),
			});
			await startRunning(
				onPostgres(Context.get(loop.services, AutomationRunner.Service)),
				automationId,
			);
			const posted = await seedMessage(run.chatId, { member: sam });
			await onDatabase((db) =>
				db
					.update(message)
					.set({ content: "Sam's aside in the run." })
					.where(eq(message.id, posted)),
			);
			const seen: Record<string, unknown[]> = {};
			const { model, requests } = scriptedWith(
				async () => {
					seen.admin = await interruptibleFor(admin, run.chatId);
					seen.sam = await interruptibleFor(sam, run.chatId);
				},
				{ text: ["Summary."] },
			);

			await loop.runTurn(run.chatId, { model });

			// Both the Manager and Contributor can interrupt this project run.
			expect(seen.admin).toEqual([
				{ replyId: expect.any(String), turnId: expect.any(String), partOfRun: true },
			]);
			expect(seen.sam).toEqual(seen.admin);
			expect(readOf(requests[0])).toContain("Summarise the night.");
			expect(readOf(requests[0])).not.toContain("Sam's aside in the run.");
		});
	});
});
