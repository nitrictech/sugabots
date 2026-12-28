import type { NewAutomation } from "@sugabots/contracts";
import {
	InvalidRoutineSchedule,
	TriggerSetInSettings,
} from "@sugabots/contracts/errors/automations";
import {
	ActionForbidden,
	ApprovalRefused,
	ResourceHidden,
} from "@sugabots/contracts/errors/proofs";
import { AUTOMATIONS_TOOL_KEY } from "@sugabots/contracts/operations/automations";
import {
	seedBot,
	seedMember,
	seedProject,
	setRole,
} from "@sugabots/core/authentication/seed.test-support";
import { AutomationRunner } from "@sugabots/core/chats/automations/automation-runner";
import { startRunning } from "@sugabots/core/chats/automations/testing";
import { startBotChat } from "@sugabots/core/chats/chats/testing";
import { aChatAwaitingReply } from "@sugabots/core/chats/turns/testing";
import {
	automation,
	automationTrigger,
	bot,
	project,
	toolCall,
} from "@sugabots/core/database/schema";
import {
	closeDatabase,
	onDatabase,
	onPostgres,
	runOnPostgres,
} from "@sugabots/core/database/testing";
import { asMember } from "@sugabots/core/operations/chats/testing";
import { operationsForTests } from "@sugabots/core/operations/testing";
import { asSchema } from "ai";
import { eq } from "drizzle-orm";
import { Context } from "effect";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import {
	botLoopOnPostgres,
	callsOf,
	failedCall,
	parkedCallOf,
	resumeAt,
	scriptedSteps,
	toolResultFor,
} from "./testing.ts";

const standup = {
	name: "Morning standup",
	instructions: "Ask the team what they are working on today.",
	routineExpression: "0 9 * * 1-5",
};
const routine = {
	kind: "routine",
	schedule: { repeat: "cron", expression: standup.routineExpression },
	timezone: "Australia/Sydney",
} as const;

describe.skipIf(!process.env.DATABASE_URL)("automation tools through the bot loop", async () => {
	const loop = await botLoopOnPostgres([]);
	const chatsAs = (member: string) => asMember(loop.call, member);
	let chatId: string;
	let workspaceId: string;
	let botId: string;
	let adminId: string;
	let defaultProject: string;

	afterAll(closeDatabase);

	beforeEach(async () => {
		({
			chatId,
			workspaceId,
			botId,
			adminId,
			projectId: defaultProject,
		} = await aChatAwaitingReply(chatsAs));
	});

	const automationsOf = (projectId: string) =>
		onDatabase((db) => db.select().from(automation).where(eq(automation.projectId, projectId)));

	const defineAutomation = async (
		triggers: NewAutomation["triggers"],
		projectId = defaultProject,
	) =>
		loop.call(await chatsAs(adminId).principal(), "automations.create", {
			projectId,
			targetBotId: botId,
			name: standup.name,
			instructions: standup.instructions,
			triggers,
		});

	const requestTool = (toolName: string, input: unknown) =>
		scriptedSteps(
			{ calls: [{ toolCallId: "automation-tool", toolName, input }] },
			{ text: ["Done."] },
		);

	const addRoutine = async (automationId: string) =>
		loop.call(await chatsAs(adminId).principal(), "automations.addTrigger", {
			projectId: defaultProject,
			automationId,
			trigger: routine,
		});

	const approve = async (ran: Awaited<ReturnType<typeof loop.runTurn>>, asker = adminId) => {
		const [parked] = await callsOf(ran.turnId);
		if (!parked) throw new Error("No call waiting for approval");
		expect(ran.outcomes).toEqual([
			{ _tag: "Waiting", approvals: [parked.approvalId], taken: true },
		]);
		await chatsAs(asker).decide({ toolCallId: parked.id, decision: "allow_once" });
		return parked;
	};

	const resume = async (ran: Awaited<ReturnType<typeof loop.runTurn>>) => {
		const principal = await ran.authentication.authenticate(ran.turnId);
		expect(
			await ran.steps.step(ran.run.request, principal, { turnId: ran.turnId, attempt: 0, step: 1 }),
		).toEqual({ _tag: "Finished" });
	};

	it.each([
		{ place: "own chat", timezone: "UTC" },
		{ place: "project chat", timezone: routine.timezone },
		{ place: "Personal Assistant's chat", timezone: "Asia/Kolkata", explicit: true },
	])(
		"creates a routine in a $place with the asker's approval in $timezone",
		async ({ place, timezone, explicit }) => {
			let source = chatId;
			let projectId = defaultProject;
			let maker = botId;
			let asker = adminId;
			if (place === "project chat") {
				asker = await seedMember(workspaceId, "editor");
				projectId = await seedProject(workspaceId, {
					managers: [adminId],
					members: [asker],
					leadBotId: botId,
				});
				const opened = await chatsAs(asker).startProjectChat({
					projectId,
					retryKey: crypto.randomUUID(),
					message: "Set up a standup.",
					timeZone: timezone,
				});
				source = opened.chat.id;
			}
			if (place === "Personal Assistant's chat") {
				const assistant = await seedBot(workspaceId, {
					createdById: adminId,
					assistantOf: adminId,
					visibility: "personal",
				});
				await onDatabase((db) =>
					db.update(bot).set({ model: "m" }).where(eq(bot.id, assistant.id)),
				);
				const opened = await startBotChat(chatsAs(adminId), {
					botId: assistant.id,
					messageId: crypto.randomUUID(),
					content: "Set up a standup.",
				});
				source = opened.chat.id;
				projectId = opened.chat.projectId;
				maker = assistant.id;
			}
			const { model, requests } = requestTool("create_automation", {
				...standup,
				name: `  ${standup.name}  `,
				...(explicit && { routineTimeZone: timezone }),
			});
			const ran = await loop.runTurn(source, { model });

			expect(requests[0]?.tools).toHaveProperty("create_automation");
			expect(requests[0]?.messages.at(-1)?.content).toContain(
				place === "project chat" ? timezone : "UTC",
			);
			expect(await automationsOf(projectId)).toEqual([]);
			const parked = await approve(ran, asker);
			expect(parked).toMatchObject({
				tool: "create_automation",
				input: standup,
				writeOrDelete: true,
			});

			if (place === "own chat") {
				const operations = await operationsForTests({ chats: loop.services });
				const call = { kind: "toolCall", toolCall: parked.id } as const;
				const current = await ran.authentication.authenticate(ran.turnId);
				await expect(
					runOnPostgres(
						operations["automations.createWithRoutine"](
							current,
							{ ...standup, instructions: "Different instructions" },
							call,
						),
					),
				).rejects.toMatchObject({ _tag: "ApprovalRefused" });
				await ran.authentication.authenticate(ran.turnId);
				await expect(
					runOnPostgres(operations["automations.createWithRoutine"](current, standup, call)),
				).rejects.toMatchObject({ _tag: "TurnExecutionSuperseded" });
				expect(await automationsOf(projectId)).toEqual([]);
			}

			await resume(ran);
			const [created] = await automationsOf(projectId);
			if (!created) throw new Error("No automation created");
			expect(created).toMatchObject({
				createdById: asker,
				createdByBotId: maker,
				targetBotId: null,
				name: standup.name,
			});
			const [completed] = await callsOf(ran.turnId);
			expect(completed).toMatchObject({
				id: parked.id,
				approvalStatus: "allowed",
				status: "completed",
				output: {
					automation: {
						id: created.id,
						paused: false,
						settingsUrl: expect.stringMatching(
							new RegExp(
								`/${place === "project chat" ? "projects" : "bots"}/[^/]+/automations/${created.id}$`,
							),
						),
						when: [{ ...routine, timezone, nextRunAt: expect.any(String) }],
					},
				},
			});
			expect(toolResultFor(requests[1], "automation-tool")).toMatchObject({
				type: "json",
				value: { automation: { id: created.id } },
			});
		},
	);

	it("closes a create approval when a manager switches off the automations tool", async () => {
		const { model } = requestTool("create_automation", standup);
		const workflow = await loop.runWorkflow(chatId, { model });
		await workflow.suspended();
		const { turnId, parked } = await parkedCallOf(workflow.executionId);
		const admin = chatsAs(adminId);
		await loop.call(await admin.principal(), "bots.update", {
			botId,
			changes: { disabledTools: [AUTOMATIONS_TOOL_KEY] },
		});

		await expect(
			admin.decide({ toolCallId: parked.id, decision: "allow_once" }),
		).rejects.toMatchObject({ _tag: "ToolApprovalConflict", reason: "toolSwitchedOff" });
		await workflow.completed();
		expect(await callsOf(turnId)).toMatchObject([
			{ id: parked.id, status: "failed", approvalStatus: "denied", decidedById: null },
		]);
		expect((await admin.approvals(workspaceId)).waiting).toEqual([]);
		expect(await automationsOf(defaultProject)).toEqual([]);
	});

	describe("changing a routine's time zone in settings", () => {
		const newTimeZone = "Pacific/Auckland";
		const requestEdit = async () => {
			const { automation: created } = await defineAutomation([routine]);
			const [trigger] = created.triggers;
			if (!trigger) throw new Error("Missing routine");
			const { model } = requestTool("update_automation", {
				automationId: created.id,
				name: "Renamed",
				routineExpression: "0 10 * * 1-5",
			});
			const changeTimeZone = async () =>
				loop.call(await chatsAs(adminId).principal(), "automations.updateTrigger", {
					projectId: defaultProject,
					automationId: created.id,
					triggerId: trigger.id,
					trigger: { ...routine, timezone: newTimeZone },
				});
			return { model, changeTimeZone };
		};

		it("closes a pending time change before Allow", async () => {
			const { model, changeTimeZone } = await requestEdit();
			const workflow = await loop.runWorkflow(chatId, { model });
			await workflow.suspended();
			const { turnId, parked } = await parkedCallOf(workflow.executionId);
			const admin = chatsAs(adminId);
			const { waiting } = await admin.approvals(workspaceId);
			await changeTimeZone();

			await expect(
				admin.decide({ toolCallId: parked.id, decision: "allow_once" }),
			).rejects.toMatchObject({
				_tag: "ToolApprovalConflict",
				reason: "automationRoutineTimeZoneChanged",
			});
			expect(waiting).toMatchObject([
				{ call: { id: parked.id, approval: { routineTimeZone: routine.timezone } } },
			]);
			await workflow.completed();
			expect(await callsOf(turnId)).toMatchObject([
				{ id: parked.id, status: "failed", decidedById: null },
			]);
			expect(await admin.approvals(workspaceId)).toMatchObject({
				waiting: [],
				answered: [
					{
						call: {
							id: parked.id,
							approval: { closedBecause: "automationRoutineTimeZoneChanged" },
						},
					},
				],
			});
		});

		it("asks again when the zone changes after Allow", async () => {
			const { model, changeTimeZone } = await requestEdit();
			const ran = await loop.runTurn(chatId, { model });
			const parked = await approve(ran);
			await changeTimeZone();

			expect(await resumeAt(ran, 1)).toMatchObject({ _tag: "Waiting" });
			const admin = chatsAs(adminId);
			expect((await admin.approvals(workspaceId)).waiting).toMatchObject([
				{
					call: {
						id: parked.id,
						approval: { id: expect.any(String), routineTimeZone: newTimeZone },
					},
				},
			]);
			const [reparked] = await callsOf(ran.turnId);
			if (!reparked?.approvalId) throw new Error("No renewed approval");
			expect(reparked.approvalId).not.toBe(parked.approvalId);
			expect((await automationsOf(defaultProject)).map(({ name }) => name)).toEqual([standup.name]);

			await admin.decide({
				toolCallId: parked.id,
				approvalId: reparked.approvalId,
				decision: "allow_once",
			});
			await resume(ran);
			expect(await callsOf(ran.turnId)).toMatchObject([
				{
					id: parked.id,
					status: "completed",
					output: { automation: { when: [{ kind: "routine", timezone: newTimeZone }] } },
				},
			]);
		});
	});

	it("closes an edit approval when a manager removes the automation before Allow", async () => {
		const { automation: created } = await defineAutomation([routine]);
		const { model } = requestTool("update_automation", { automationId: created.id, paused: true });
		const workflow = await loop.runWorkflow(chatId, { model });
		await workflow.suspended();
		const { turnId, parked } = await parkedCallOf(workflow.executionId);
		const admin = chatsAs(adminId);
		await loop.call(await admin.principal(), "automations.remove", {
			projectId: defaultProject,
			automationId: created.id,
		});

		await setRole(workspaceId, adminId, "viewer");
		await expect(
			admin.decide({ toolCallId: parked.id, decision: "allow_once" }),
		).rejects.toMatchObject({ _tag: "ActionForbidden" });
		expect(await callsOf(turnId)).toMatchObject([{ id: parked.id, approvalStatus: "pending" }]);

		await setRole(workspaceId, adminId, "admin");
		await expect(
			admin.decide({ toolCallId: parked.id, decision: "allow_once" }),
		).rejects.toMatchObject({ _tag: "ToolApprovalConflict", reason: "automationRemoved" });
		await workflow.completed();
		expect(await callsOf(turnId)).toMatchObject([
			{ id: parked.id, status: "failed", approvalStatus: "denied", decidedById: null },
		]);
		expect((await admin.approvals(workspaceId)).waiting).toEqual([]);
	});

	it.each([
		{ name: "adds a first routine", triggers: [], expression: "0 10 * * 1-5" },
		{ name: "replaces a sole routine", triggers: [routine], expression: "0 10 * * 1-5" },
		{
			name: "leaves a webhook alone",
			triggers: [{ kind: "webhook" }] as const,
			expression: undefined,
		},
		{
			name: "refuses to replace a webhook",
			triggers: [{ kind: "webhook" }] as const,
			expression: "0 10 * * 1-5",
			error: new TriggerSetInSettings(),
			asks: false,
		},
		{
			name: "refuses to replace multiple triggers",
			triggers: [routine, { kind: "webhook" }] as const,
			expression: "0 10 * * 1-5",
			error: new TriggerSetInSettings(),
			asks: false,
		},
		{
			name: "refuses an invalid schedule",
			triggers: [routine],
			expression: "not cron",
			error: new InvalidRoutineSchedule({ reason: "notFiveFields" }),
		},
	])("$name in an edit", async ({ triggers, expression, error, asks = true }) => {
		const { automation: created } = await defineAutomation(triggers);
		const input = {
			automationId: created.id,
			name: "Renamed",
			paused: true,
			...(expression === undefined ? {} : { routineExpression: expression }),
		};
		const { model, requests } = requestTool("update_automation", input);
		const ran = await loop.runTurn(chatId, { model });
		expect(requests[0]?.tools).toHaveProperty("update_automation");
		if (asks) {
			const parked = await approve(ran);
			expect(parked).toMatchObject({ tool: "update_automation", input, writeOrDelete: true });
			expect(await automationsOf(defaultProject)).toMatchObject([
				{ name: created.name, state: "enabled" },
			]);
			await resume(ran);
		}

		const [completed] = await callsOf(ran.turnId);
		if (error) {
			expect(completed).toMatchObject({
				approvalStatus: asks ? "allowed" : null,
				status: "failed",
				error: error.userMessage,
			});
			expect(await automationsOf(defaultProject)).toMatchObject([
				{ name: created.name, state: "enabled" },
			]);
			expect(toolResultFor(requests[1], "automation-tool")).toEqual(failedCall(error.userMessage));
			return;
		}
		expect(completed).toMatchObject({
			approvalStatus: "allowed",
			status: "completed",
			output: {
				automation: {
					id: created.id,
					name: "Renamed",
					paused: true,
					when: expression
						? [
								{
									...routine,
									timezone: triggers.length ? routine.timezone : "UTC",
									schedule: { repeat: "cron", expression },
									nextRunAt: null,
								},
							]
						: [{ kind: "webhook" }],
				},
			},
		});
		expect(await automationsOf(defaultProject)).toMatchObject([
			{ name: "Renamed", state: "paused", targetBotId: botId },
		]);
	});

	it("changes just the saved zone without replacing a calendar schedule with cron", async () => {
		const schedule = {
			repeat: "weekly",
			every: 2,
			times: [540],
			days: ["fri"],
			startsOn: "2026-10-01",
		} as const;
		const { automation: created } = await defineAutomation([{ ...routine, schedule }]);
		const timezone = "Europe/Kyiv";
		const { model } = requestTool("update_automation", {
			automationId: created.id,
			routineTimeZone: timezone,
		});
		const ran = await loop.runTurn(chatId, { model });
		await approve(ran);
		await resume(ran);
		expect(await callsOf(ran.turnId)).toMatchObject([
			{
				status: "completed",
				output: { automation: { when: [{ kind: "routine", schedule, timezone }] } },
			},
		]);
	});

	it.each([
		{ change: "adds", triggers: [] },
		{ change: "replaces", triggers: [routine] },
	] as const)(
		"closes a routine edit approval when a manager $change the routine before Allow",
		async ({ triggers }) => {
			const { automation: created } = await defineAutomation(triggers);
			const { model, requests } = requestTool("update_automation", {
				automationId: created.id,
				routineExpression: "0 10 * * 1-5",
			});
			const workflow = await loop.runWorkflow(chatId, { model });
			await workflow.suspended();
			const { turnId, parked } = await parkedCallOf(workflow.executionId);

			const admin = chatsAs(adminId);
			const { waiting } = await admin.approvals(workspaceId);
			const [original] = created.triggers;
			if (original) {
				await loop.call(await admin.principal(), "automations.removeTrigger", {
					projectId: defaultProject,
					automationId: created.id,
					triggerId: original.id,
				});
			}
			await addRoutine(created.id);

			const error = "This approval was closed because the automation's routine changed.";
			await expect(
				admin.decide({ toolCallId: parked.id, decision: "allow_once" }),
			).rejects.toMatchObject({
				_tag: "ToolApprovalConflict",
				reason: "automationRoutineChanged",
			});
			expect(waiting).toMatchObject([
				{
					call: { id: parked.id, approval: { routineChange: triggers.length ? "replace" : "add" } },
				},
			]);
			await workflow.completed();
			expect(await callsOf(turnId)).toMatchObject([
				{ id: parked.id, approvalStatus: "denied", status: "failed", error },
			]);
			expect(await admin.approvals(workspaceId)).toMatchObject({
				waiting: [],
				answered: [
					{
						call: { id: parked.id, approval: { closedBecause: "automationRoutineChanged" }, error },
					},
				],
			});
			expect(JSON.stringify(requests[1]?.continuationMessages)).toContain(error);
		},
	);

	it("asks again when a routine is added after Allow and before the edit runs", async () => {
		const { automation: created } = await defineAutomation([]);
		const { model } = requestTool("update_automation", {
			automationId: created.id,
			name: "Renamed",
			routineExpression: "0 10 * * 1-5",
		});
		const ran = await loop.runTurn(chatId, { model });
		const parked = await approve(ran);
		await addRoutine(created.id);

		const principal = await ran.authentication.authenticate(ran.turnId);
		expect(
			await ran.steps.step(ran.run.request, principal, {
				turnId: ran.turnId,
				attempt: 0,
				step: 1,
			}),
		).toMatchObject({ _tag: "Waiting" });
		const [reparked] = await callsOf(ran.turnId);
		expect(reparked).toMatchObject({ id: parked.id, approvalStatus: "pending" });
		expect(reparked?.approvalId).not.toBe(parked.approvalId);
		expect(await automationsOf(defaultProject)).toMatchObject([{ name: created.name }]);
		expect(
			await onDatabase((db) =>
				db.select().from(automationTrigger).where(eq(automationTrigger.automationId, created.id)),
			),
		).toMatchObject([{ settings: routine }]);
		expect((await chatsAs(adminId).approvals(workspaceId)).waiting).toMatchObject([
			{ call: { id: parked.id, approval: { routineChange: "replace" } } },
		]);
	});

	it("lets a viewer list automations but refuses their bot's writes without asking for approval", async () => {
		const viewer = await seedMember(workspaceId, "viewer");
		const projectId = await seedProject(workspaceId, {
			managers: [adminId],
			members: [viewer],
			leadBotId: botId,
		});
		const { automation: created } = await defineAutomation([routine], projectId);
		const started = await chatsAs(viewer).startProjectChat({
			projectId,
			retryKey: crypto.randomUUID(),
			message: "List the standup and pause it.",
		});
		const { model, requests } = scriptedSteps(
			{
				calls: [
					{ toolCallId: "list", toolName: "list_automations", input: {} },
					{
						toolCallId: "change",
						toolName: "update_automation",
						input: { automationId: created.id, paused: true },
					},
				],
			},
			{ text: ["I couldn't pause it."] },
		);
		const ran = await loop.runTurn(started.chat.id, { model });
		const error = new ActionForbidden({ proof: "CanManageAutomations" }).userMessage;
		const listingTool = requests[0]?.tools?.list_automations;
		if (!listingTool) throw new Error("No listing tool was offered");
		expect(await asSchema(listingTool.inputSchema).jsonSchema).toMatchObject({ type: "object" });
		expect(await callsOf(ran.turnId)).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					tool: "list_automations",
					writeOrDelete: false,
					approvalStatus: null,
					status: "completed",
					output: {
						automations: [
							expect.objectContaining({ id: created.id, when: [expect.objectContaining(routine)] }),
						],
					},
				}),
				expect.objectContaining({
					tool: "update_automation",
					approvalStatus: null,
					status: "failed",
					error,
				}),
			]),
		);
		expect(await automationsOf(projectId)).toMatchObject([{ state: "enabled" }]);
		expect(toolResultFor(requests[1], "list")).toMatchObject({
			type: "json",
			value: { automations: [{ id: created.id }] },
		});
		expect(toolResultFor(requests[1], "change")).toEqual(failedCall(error));
	});

	it("hides the bot's own automation from an update in a different project", async () => {
		const { automation: owned } = await defineAutomation([routine]);
		const projectId = await seedProject(workspaceId, { managers: [adminId], leadBotId: botId });
		const opened = await chatsAs(adminId).startProjectChat({
			projectId,
			retryKey: crypto.randomUUID(),
			message: "Pause the standup.",
		});
		const { model, requests } = requestTool("update_automation", {
			automationId: owned.id,
			paused: true,
		});
		const ran = await loop.runTurn(opened.chat.id, { model });
		const error = new ResourceHidden({ resource: "automation" }).userMessage;
		expect(await callsOf(ran.turnId)).toMatchObject([
			{ approvalStatus: null, status: "failed", error },
		]);
		expect(await automationsOf(defaultProject)).toMatchObject([{ state: "enabled" }]);
		expect(toolResultFor(requests[1], "automation-tool")).toEqual(failedCall(error));
	});

	it.each(["project", "default project"])(
		"lists automations in a run in a %s and withholds both writes",
		async (place) => {
			const projectId =
				place === "default project"
					? defaultProject
					: await seedProject(workspaceId, { managers: [adminId], leadBotId: botId });
			const { automation: created } = await defineAutomation([], projectId);
			const run = await loop.call(await chatsAs(adminId).principal(), "automations.run", {
				projectId,
				automationId: created.id,
				requestId: crypto.randomUUID(),
				timeZone: "Asia/Kathmandu",
			});
			await startRunning(
				onPostgres(Context.get(loop.services, AutomationRunner.Service)),
				created.id,
			);
			const { model, requests } = requestTool("list_automations", {});
			const ran = await loop.runTurn(run.chatId, { model });
			expect(requests[0]?.messages.at(-1)?.content).toContain("Asia/Kathmandu");
			expect(requests[0]?.tools).toHaveProperty("list_automations");
			expect(requests[0]?.tools).not.toHaveProperty("create_automation");
			expect(requests[0]?.tools).not.toHaveProperty("update_automation");
			expect(await callsOf(ran.turnId)).toMatchObject([
				{ tool: "list_automations", approvalStatus: null, status: "completed" },
			]);
			expect(toolResultFor(requests[1], "automation-tool")).toMatchObject({
				type: "json",
				value: { automations: [{ id: created.id }] },
			});
			await expect(
				loop.call(ran.principal, "automations.createWithRoutine", standup),
			).rejects.toMatchObject({ _tag: "ResourceHidden" });
		},
	);

	it("lists automations in a bot's default-project automation feed", async () => {
		const { automation: created } = await defineAutomation([routine]);
		const admin = chatsAs(adminId);
		const feed = await admin.openAutomationFeed({
			workspace: workspaceId,
			automationId: created.id,
		});
		await admin.send({
			chatId: feed.id,
			retryKey: crypto.randomUUID(),
			message: "List the automations.",
			timeZone: "America/New_York",
		});
		const { model, requests } = requestTool("list_automations", {});
		const ran = await loop.runTurn(feed.id, { model });
		expect(requests[0]?.messages.at(-1)?.content).toContain("America/New_York");

		expect(requests[0]?.tools).toHaveProperty("list_automations");
		expect(requests[0]?.tools).not.toHaveProperty("create_automation");
		expect(requests[0]?.tools).not.toHaveProperty("update_automation");
		expect(await callsOf(ran.turnId)).toMatchObject([
			{ tool: "list_automations", status: "completed", approvalStatus: null },
		]);
		expect(toolResultFor(requests[1], "automation-tool")).toMatchObject({
			type: "json",
			value: { automations: [{ id: created.id }] },
		});
	});

	it("hides the automation list when the turn's project is being deleted", async () => {
		const projectId = await seedProject(workspaceId, { managers: [adminId], leadBotId: botId });
		const { automation: created } = await defineAutomation([routine], projectId);
		const { chat } = await chatsAs(adminId).startProjectChat({
			projectId,
			retryKey: crypto.randomUUID(),
			message: "List the automations.",
		});
		const { model } = requestTool("list_automations", {});
		const ran = await loop.runTurn(chat.id, { model });
		expect(await callsOf(ran.turnId)).toMatchObject([
			{ status: "completed", output: { automations: [{ id: created.id }] } },
		]);

		await onDatabase((db) =>
			db.update(project).set({ deleting: true }).where(eq(project.id, projectId)),
		);

		await expect(loop.call(ran.principal, "automations.listInChat", {})).rejects.toMatchObject({
			_tag: "ResourceHidden",
			resource: "project",
		});
	});

	it("runs a previously approved edit whose stored UUID was uppercase", async () => {
		const { automation: created } = await defineAutomation([]);
		const input = { automationId: created.id, name: "Renamed" };
		const oldInput = { ...input, automationId: created.id.toUpperCase() };
		const { model } = requestTool("update_automation", oldInput);
		const ran = await loop.runTurn(chatId, { model });
		const parked = await approve(ran);
		expect(parked.input).toEqual(input);

		await onDatabase((db) =>
			db
				.update(toolCall)
				.set({ input: oldInput, executionInput: oldInput })
				.where(eq(toolCall.id, parked.id)),
		);
		await resume(ran);

		expect(await callsOf(ran.turnId)).toMatchObject([{ id: parked.id, status: "completed" }]);
		expect(await automationsOf(defaultProject)).toMatchObject([
			{ id: created.id, name: input.name },
		]);
	});

	it("rechecks tool access after approval", async () => {
		const { model, requests } = requestTool("create_automation", standup);
		const ran = await loop.runTurn(chatId, { model });
		await approve(ran);
		await onDatabase((db) =>
			db
				.update(bot)
				.set({ disabledTools: ["automations"] })
				.where(eq(bot.id, botId)),
		);

		await resume(ran);
		const error = new ApprovalRefused({ reason: "automationsOff" }).userMessage;
		expect(await callsOf(ran.turnId)).toMatchObject([{ status: "failed", error }]);
		expect(await automationsOf(defaultProject)).toEqual([]);
		expect(toolResultFor(requests[1], "automation-tool")).toEqual(failedCall(error));
	});
});
