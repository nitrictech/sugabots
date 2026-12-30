import { createHash, randomUUID } from "node:crypto";
import {
	type AutomationProjectAccess,
	botStartedChatSchema,
	FILE_EDIT_TOOL,
	FILE_LIST_TOOL,
	FILE_READ_TOOL,
	FILE_WRITE_TOOL,
	START_CHAT_TOOL,
} from "@sugabots/contracts";
import { ActionForbidden, ResourceHidden } from "@sugabots/contracts/errors/proofs";
import {
	seedAutomation,
	seedBot,
	seedMember,
	seedMessage,
	seedProject,
	seedProjectChat,
	seedRun,
} from "@sugabots/core/authentication/seed.test-support";
import { aChatAwaitingReply, releaseTurn, waitingTurns } from "@sugabots/core/chats/turns/testing";
import { Turns } from "@sugabots/core/chats/turns/turns";
import {
	bot,
	chat,
	file,
	membership,
	message,
	project,
	projectBot,
} from "@sugabots/core/database/schema";
import { closeDatabase, onDatabase, runOnPostgres } from "@sugabots/core/database/testing";
import { Files } from "@sugabots/core/files/files";
import { storedEditRequest } from "@sugabots/core/files/live-documents/testing";
import { asMember } from "@sugabots/core/operations/chats/testing";
import { Models } from "@sugabots/core/providers/models/models";
import { DisplayName } from "@sugabots/errors";
import { and, eq } from "drizzle-orm";
import { Context, Schema, Stream } from "effect";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import {
	botLoopOnPostgres,
	calling,
	callsOf,
	resumeAt,
	scriptedSteps,
	toolResultFor,
} from "./testing.ts";

describe.skipIf(!process.env.DATABASE_URL)("written file tools, against Postgres", async () => {
	const loop = await botLoopOnPostgres([]);
	const chatsAs = (memberId: string) => asMember(loop.call, memberId);
	let chatId: string;
	let workspaceId: string;
	let botId: string;
	let adminId: string;
	let defaultProject: string;

	beforeEach(async () => {
		({
			chatId,
			workspaceId,
			botId,
			adminId,
			projectId: defaultProject,
		} = await aChatAwaitingReply(chatsAs));
	});

	afterAll(closeDatabase);

	const filesIn = (source: string) =>
		onDatabase((db) => db.select().from(file).where(eq(file.createdInChatId, source)));

	const makePersonalAssistant = () =>
		onDatabase((db) =>
			db.update(bot).set({ assistantOf: adminId, visibility: "personal" }).where(eq(bot.id, botId)),
		);

	describe("edit requests that steer a turn", () => {
		const draft = () =>
			runOnPostgres(
				Files.seedWrittenFile(
					{ chatId, botId },
					{ kind: "markdown", title: "Plan", content: "Friday" },
				),
			);
		const requestEdit = async (fileId: string) =>
			loop.call(await chatsAs(adminId).principal(), "files.requestEdit", {
				chatId,
				botId,
				fileId,
				retryKey: randomUUID(),
				message: "Move it to Monday",
				instruction: "Move it to Monday",
			});
		const edit = (
			toolCallId: string,
			fileId: string,
			baseVersion: number,
			oldText: string,
			newText: string,
		) => ({
			calls: [
				{ toolCallId, toolName: FILE_EDIT_TOOL, input: { fileId, baseVersion, oldText, newText } },
			],
		});

		it("applies a planned edit directly and suggests the edit the next step reads", async () => {
			const { id } = await draft();
			const { model, requests } = scriptedSteps(
				edit("original", id, 1, "Friday", "Saturday"),
				edit("requested", id, 2, "Saturday", "Monday"),
				{ text: ["Done."] },
			);
			let requestId: string | undefined;
			let answeredBeforeReading: boolean | undefined;
			const workflow = await loop.runWorkflow(
				chatId,
				{ model },
				{
					beforeRecord: async (method) => {
						if (requests.length !== 1) return;
						if (method === "recordToolCall") requestId = (await requestEdit(id)).id;
						if (method === "makeModelRequest" && requestId) {
							answeredBeforeReading = (await storedEditRequest(id, requestId))?.answered;
						}
					},
				},
			);
			await workflow.completed();

			if (!requestId) throw new Error("No edit was requested");
			expect
				.soft(toolResultFor(requests[1], "original"))
				.toMatchObject({ value: { status: "written", version: 2 } });
			expect(answeredBeforeReading).toBe(false);
			expect(JSON.stringify(requests[1]?.continuationMessages)).toContain("Move it to Monday");
			expect(toolResultFor(requests[2], "requested")).toMatchObject({
				value: { status: "suggested" },
			});
			expect(await chatsAs(adminId).files.getVersion(id, 2)).toMatchObject({ content: "Saturday" });
			expect((await storedEditRequest(id, requestId))?.answered).toBe(true);
		});

		it("settles a request the model read when the turn ends without a file change", async () => {
			const { id } = await draft();
			const { model, requests } = scriptedSteps({ text: ["Please confirm the date."] });
			let requestId: string | undefined;
			await loop.runTurn(
				chatId,
				{ model },
				{
					beforeSteps: async () => {
						requestId = (await requestEdit(id)).id;
					},
				},
			);
			if (!requestId) throw new Error("No edit was requested");
			expect(JSON.stringify(requests[0]?.continuationMessages)).toContain("Move it to Monday");
			expect((await storedEditRequest(id, requestId))?.answered).toBe(true);
			expect(await chatsAs(adminId).files.versions(id)).toHaveLength(1);
		});

		it.each(["interrupted", "failed"] as const)(
			"keeps an earlier unread edit request waiting until the turn after the %s turn suggests its edit",
			async (ending) => {
				const { id } = await draft();
				const { model } = scriptedSteps(
					new Models.ProviderQuotaExhausted({
						provider: DisplayName.fromRecord("Test provider"),
						model: DisplayName.fromRecord("m"),
						cause: new Error("402"),
					}),
				);
				let requestId: string | undefined;
				const first = await loop.runTurn(
					chatId,
					{ model },
					{
						beforeSteps: async (turnId) => {
							if (ending === "failed") {
								const waiting = await seedMessage(chatId, { member: adminId });
								await runOnPostgres(
									Context.get(loop.services, Turns.Service).ask({
										chatId,
										botId,
										triggerMessageId: waiting,
										reason: "mention",
									}),
								);
							}
							requestId = (await requestEdit(id)).id;
							await chatsAs(adminId).send({
								chatId,
								retryKey: randomUUID(),
								message: "Also tell me when it is done",
								steerTurnId: turnId,
							});
							if (ending === "interrupted")
								await chatsAs(adminId).interruptTurn({ chatId, turnId });
						},
					},
				);
				if (!requestId) throw new Error("No edit was requested");
				const afterFirst = await storedEditRequest(id, requestId);
				await runOnPostgres(releaseTurn(first.run));

				const next = scriptedSteps(edit("requested", id, 1, "Friday", "Monday"), {
					text: ["Done."],
				});
				await loop.runTurn(chatId, { model: next.model });

				expect.soft(afterFirst?.answered).toBe(false);
				expect(JSON.stringify(next.requests[0]?.messages)).toContain("Move it to Monday");
				expect(JSON.stringify(next.requests[0]?.messages)).toContain(
					"Also tell me when it is done",
				);
				expect(toolResultFor(next.requests[1], "requested")).toMatchObject({
					value: { status: "suggested" },
				});
				expect(await chatsAs(adminId).files.versions(id)).toHaveLength(1);
				expect((await storedEditRequest(id, requestId))?.answered).toBe(true);
			},
		);

		it("keeps an edit request waiting across a retry and settles it if the bot loses its model", async () => {
			const { id } = await draft();
			const { model } = scriptedSteps(
				new Models.ProviderServerError({
					provider: DisplayName.fromRecord("Test provider"),
					model: DisplayName.fromRecord("m"),
					cause: new Error("503"),
				}),
			);
			let requestId: string | undefined;
			const first = await loop.runTurn(
				chatId,
				{ model },
				{
					beforeSteps: async () => {
						requestId = (await requestEdit(id)).id;
					},
				},
			);
			if (!requestId) throw new Error("No edit was requested");
			expect(first.outcomes).toMatchObject([{ _tag: "Retry" }]);
			expect((await storedEditRequest(id, requestId))?.answered).toBe(false);
			await onDatabase((db) => db.update(bot).set({ model: null }).where(eq(bot.id, botId)));
			await first.steps.open(first.run.request, 1);
			expect((await storedEditRequest(id, requestId))?.answered).toBe(true);
			expect(await runOnPostgres(waitingTurns({ chatId, botId }))).toEqual([]);
		});
	});

	const queueRun = async (
		projectId: string,
		trigger: Parameters<typeof seedRun>[3],
		existingId?: string,
	) => {
		const automationId = existingId ?? (await seedAutomation(workspaceId, projectId));
		const started = await seedRun(workspaceId, automationId, botId, trigger);
		await runOnPostgres(
			Context.get(loop.services, Turns.Service).ask({
				chatId: started.chat,
				botId,
				triggerMessageId: started.triggerMessage,
				reason: "automation",
			}),
		);
		return started.chat;
	};

	it("creates a private file without another access prompt", async () => {
		await makePersonalAssistant();
		const input = { kind: "markdown", title: "  Notes  ", content: "# Notes" };
		const { model } = scriptedSteps(
			{ calls: [{ toolCallId: "write-notes", toolName: FILE_WRITE_TOOL, input }] },
			{ text: ["Done."] },
		);
		const ran = await loop.runTurn(chatId, { model });
		expect(await filesIn(chatId)).toMatchObject([{ title: "Notes", currentVersion: 1 }]);
		expect(await callsOf(ran.turnId)).toMatchObject([
			{ status: "completed", approvalStatus: null, executionInput: { ...input, title: "Notes" } },
		]);
	});

	it("writes a report in a routine run without approval", async () => {
		const projectId = await seedProject(workspaceId, { managers: [adminId], leadBotId: botId });
		const runChat = await queueRun(projectId, "routine");
		const { model, requests } = scriptedSteps(
			{
				calls: [
					{
						toolCallId: "write-report",
						toolName: FILE_WRITE_TOOL,
						input: { kind: "markdown", title: "Weekly report", content: "# Weekly report" },
					},
				],
			},
			{ text: ["The report is ready."] },
		);

		const ran = await loop.runTurn(runChat, { model });

		expect(ran.principal._tag).toBe("AutomationRun");
		expect(requests[0]?.tools).toHaveProperty(FILE_WRITE_TOOL);
		const [report] = await filesIn(runChat);
		if (!report) throw new Error("The run did not write its report");
		expect(report).toMatchObject({
			title: "Weekly report",
			currentVersion: 1,
			createdByBotId: botId,
		});
		expect(await callsOf(ran.turnId)).toMatchObject([
			{
				tool: FILE_WRITE_TOOL,
				status: "completed",
				approvalStatus: null,
				output: { status: "written", fileId: report.id, version: 1 },
			},
		]);
		expect(await chatsAs(adminId).files.getVersion(report.id, 1)).toMatchObject({
			content: "# Weekly report",
		});
	});

	it.each(["github", "webhook"] as const)(
		"identifies a page written in a %s run, once the run is gone too",
		async (outsideRun) => {
			const runChat = await queueRun(defaultProject, outsideRun);
			const input = { kind: "html", title: "Report", content: "<p>Weekly report</p>" };
			const { model } = scriptedSteps(
				{ calls: [{ toolCallId: "write-page", toolName: FILE_WRITE_TOOL, input }] },
				{ text: ["Done."] },
			);

			await loop.runTurn(runChat, { model });

			const [page] = await filesIn(runChat);
			if (!page) throw new Error("The run did not write its page");
			const files = chatsAs(adminId).files;
			expect(await files.get(page.id)).toMatchObject({ ...input, outsideRun });
			expect(await files.getVersion(page.id, 1)).toMatchObject({ ...input, outsideRun });

			await onDatabase((db) => db.delete(chat).where(eq(chat.id, runChat)));
			expect(await files.get(page.id)).toMatchObject({ ...input, chatId: null, outsideRun });
		},
	);

	it.each(
		(["personal", "public"] as const).flatMap((visibility) =>
			(["routine", "webhook", "github"] as const).map((trigger) => ({ visibility, trigger })),
		),
	)(
		"reads then edits a $visibility bot's own $trigger run file without approval",
		async ({ visibility, trigger }) => {
			await onDatabase((db) => db.update(bot).set({ visibility }).where(eq(bot.id, botId)));
			const runChat = await queueRun(defaultProject, trigger);
			const report = await runOnPostgres(
				Files.seedWrittenFile(
					{ chatId: runChat, botId },
					{ kind: "markdown", title: "Report", content: "# Draft" },
				),
			);
			const editInput = { fileId: report.id, baseVersion: 0, oldText: "", newText: "# Final" };
			const script = scriptedSteps(
				{ calls: [{ toolCallId: "read", toolName: FILE_READ_TOOL, input: { fileId: report.id } }] },
				{ calls: [{ toolCallId: "edit", toolName: FILE_EDIT_TOOL, input: editInput }] },
				{ text: ["Done."] },
			);
			const model = Models.fromStream((request) => {
				if (script.requests.length === 1) {
					const { value } = Schema.decodeUnknownSync(
						Schema.Struct({
							value: Schema.Struct({ version: Schema.Int, content: Schema.String }),
						}),
					)(toolResultFor(request, "read"));
					editInput.baseVersion = value.version;
					editInput.oldText = value.content;
				}
				return script.model.stream(request);
			});
			const ran = await loop.runTurn(runChat, { model });

			expect(ran.outcomes.at(-1)).toMatchObject({ _tag: "Finished" });
			expect(await callsOf(ran.turnId)).toMatchObject([
				{ tool: FILE_READ_TOOL, status: "completed", approvalStatus: null },
				{
					tool: FILE_EDIT_TOOL,
					status: "completed",
					approvalStatus: null,
					output: { fileId: report.id, version: 2 },
				},
			]);
			expect(await chatsAs(adminId).files.getVersion(report.id, 2)).toMatchObject({
				content: "# Final",
			});
		},
	);

	it.each(["webhook", "github"] as const)(
		"still asks before reading a file outside a Personal bot's %s run",
		async (trigger) => {
			await makePersonalAssistant();
			const report = await runOnPostgres(
				Files.seedWrittenFile(
					{ chatId, botId },
					{ kind: "markdown", title: "Other work", content: "Outside this run" },
				),
			);
			const runChat = await queueRun(defaultProject, trigger);
			const { model } = scriptedSteps({
				calls: [{ toolCallId: "read", toolName: FILE_READ_TOOL, input: { fileId: report.id } }],
			});
			const ran = await loop.runTurn(runChat, { model });
			expect(await callsOf(ran.turnId)).toMatchObject([
				{
					tool: FILE_READ_TOOL,
					status: "awaiting_approval",
					approvalStatus: "pending",
					output: null,
				},
			]);
		},
	);

	const approveBriefFrom = async (sourceChatId: string) => {
		const parent = await loop.runTurn(
			sourceChatId,
			calling(START_CHAT_TOOL, { title: "Report", brief: "Check the report." }),
		);
		const [brief] = await callsOf(parent.turnId);
		if (!brief) throw new Error("No brief call");
		await chatsAs(adminId).decide({ toolCallId: brief.id, decision: "allow_once" });
		expect(await resumeAt(parent, 1)).toEqual({ _tag: "Finished" });
		const [started] = await callsOf(parent.turnId);
		const { chat } = Schema.decodeUnknownSync(Schema.Struct({ chat: botStartedChatSchema }))(
			started?.output,
		);
		return chat.id;
	};

	it.each(["follow-up", "brief"])("asks to use other chats' files in a webhook %s", async (via) => {
		await makePersonalAssistant();
		const report = await runOnPostgres(
			Files.seedWrittenFile(
				{ chatId, botId },
				{ kind: "markdown", title: "Other work", content: "Draft" },
			),
		);
		const automation = await seedAutomation(workspaceId, defaultProject);
		const run = await seedRun(workspaceId, automation, botId, "webhook", { state: "completed" });
		await chatsAs(adminId).send({
			chatId: run.chat,
			retryKey: randomUUID(),
			message: "Check the report.",
		});
		const workingChat = via === "brief" ? await approveBriefFrom(run.chat) : run.chat;
		const fileId = report.id;
		const { model } = scriptedSteps({
			calls: [
				{ toolCallId: "read", toolName: FILE_READ_TOOL, input: { fileId } },
				{
					toolCallId: "edit",
					toolName: FILE_EDIT_TOOL,
					input: { fileId, baseVersion: 1, oldText: "Draft", newText: "Final" },
				},
				{
					toolCallId: "replace",
					toolName: FILE_WRITE_TOOL,
					input: {
						fileId,
						baseVersion: 1,
						baseRevision: createHash("sha256").update("Draft").digest("hex"),
						content: "Final",
					},
				},
			],
		});
		const ran = await loop.runTurn(workingChat, { model });
		const calls = await callsOf(ran.turnId);
		expect(calls).toHaveLength(3);
		for (const call of calls)
			expect(call).toMatchObject({
				status: "awaiting_approval",
				approvalStatus: "pending",
				output: null,
			});
		expect(await filesIn(chatId)).toMatchObject([{ id: fileId, currentVersion: 1 }]);
	});

	it.each(["ordinary bot", "Personal Assistant"])(
		"refuses a GitHub run's cross-chat file changes for a %s",
		async (botKind) => {
			if (botKind === "Personal Assistant") await makePersonalAssistant();
			const projectId = defaultProject;
			const otherChat = await seedProjectChat(workspaceId, projectId, adminId);
			const report = await runOnPostgres(
				Files.seedWrittenFile(
					{ chatId: otherChat, botId },
					{ kind: "markdown", title: "Report", content: "# Draft" },
				),
			);
			const runChat = await queueRun(projectId, "github");
			const { model, requests } = scriptedSteps(
				{
					calls: [
						{
							toolCallId: "edit",
							toolName: FILE_EDIT_TOOL,
							input: { fileId: report.id, baseVersion: 1, oldText: "Draft", newText: "Final" },
						},
						{
							toolCallId: "replace",
							toolName: FILE_WRITE_TOOL,
							input: {
								fileId: report.id,
								baseVersion: 1,
								baseRevision: createHash("sha256").update("# Draft").digest("hex"),
								content: "# Final",
							},
						},
					],
				},
				{ text: ["Cannot change it."] },
			);
			const ran = await loop.runTurn(runChat, { model });

			expect(requests[0]?.tools).toHaveProperty(FILE_EDIT_TOOL);
			expect(requests[0]?.tools).toHaveProperty(FILE_WRITE_TOOL);
			const error = new ActionForbidden({ proof: "CanChangeFile" }).userMessage;
			const calls = await callsOf(ran.turnId);
			expect(calls).toHaveLength(2);
			expect(calls).toEqual(
				expect.arrayContaining([
					expect.objectContaining({
						tool: FILE_EDIT_TOOL,
						status: "failed",
						approvalStatus: null,
						error,
					}),
					expect.objectContaining({
						tool: FILE_WRITE_TOOL,
						status: "failed",
						approvalStatus: null,
						error,
					}),
				]),
			);
			expect(await filesIn(otherChat)).toMatchObject([{ id: report.id, currentVersion: 1 }]);
			expect(JSON.stringify(requests[1]?.continuationMessages)).toContain(error);
		},
	);

	it.each(["webhook", "github"] as const)(
		"writes private files in a %s run without another access prompt",
		async (trigger) => {
			await makePersonalAssistant();
			const runChat = await queueRun(defaultProject, trigger);
			const input = { kind: "markdown", title: "Report", content: "# Report" };
			const { model, requests } = scriptedSteps(
				{ calls: [{ toolCallId: "write-report", toolName: FILE_WRITE_TOOL, input }] },
				{ text: ["Done."] },
			);
			const ran = await loop.runTurn(runChat, { model });

			expect(ran.principal).toMatchObject({ _tag: "BotForAsker", asker: adminId });
			expect(requests[0]?.tools).toHaveProperty(FILE_WRITE_TOOL);
			expect(ran.outcomes.at(-1)).toMatchObject({ _tag: "Finished" });
			expect(await callsOf(ran.turnId)).toMatchObject([
				{ tool: FILE_WRITE_TOOL, status: "completed", approvalStatus: null },
			]);
			expect(await filesIn(runChat)).toMatchObject([{ title: "Report", currentVersion: 1 }]);
		},
	);

	it("edits private files without another access prompt", async () => {
		await makePersonalAssistant();
		const report = await runOnPostgres(
			Files.seedWrittenFile(
				{ chatId, botId },
				{ kind: "markdown", title: "Report", content: "# Draft" },
			),
		);
		const input = { fileId: report.id, baseVersion: 1, oldText: "Draft", newText: "Final" };
		const { model, requests } = scriptedSteps(
			{ calls: [{ toolCallId: "edit-report", toolName: FILE_EDIT_TOOL, input }] },
			{ text: ["Done."] },
		);
		const ran = await loop.runTurn(chatId, { model });

		expect(requests[0]?.tools).toHaveProperty(FILE_EDIT_TOOL);
		expect(ran.outcomes.at(-1)).toMatchObject({ _tag: "Finished" });
		expect(await callsOf(ran.turnId)).toMatchObject([
			{ tool: FILE_EDIT_TOOL, status: "completed", approvalStatus: null },
		]);
		expect(await filesIn(chatId)).toMatchObject([{ id: report.id, currentVersion: 2 }]);
	});

	it("closes a file edit's approval when the file is deleted before Allow", async () => {
		const projectId = await seedProject(workspaceId, { managers: [adminId], leadBotId: botId });
		const briefed = await seedProjectChat(workspaceId, projectId, adminId);
		const triggerMessageId = await seedMessage(briefed, { bot: botId });
		await onDatabase((db) =>
			db
				.update(message)
				.set({ briefTurnRule: "askBeforeAllTools" })
				.where(eq(message.id, triggerMessageId)),
		);
		await runOnPostgres(
			Context.get(loop.services, Turns.Service).ask({
				chatId: briefed,
				botId,
				triggerMessageId,
				reason: "brief",
			}),
		);
		const report = await runOnPostgres(
			Files.seedWrittenFile(
				{ chatId: briefed, botId },
				{ kind: "markdown", title: "Report", content: "# Draft" },
			),
		);
		const input = { fileId: report.id, baseVersion: 1, oldText: "Draft", newText: "Final" };
		const { model } = scriptedSteps(
			{ calls: [{ toolCallId: "edit-report", toolName: FILE_EDIT_TOOL, input }] },
			{ text: ["Done."] },
		);
		const ran = await loop.runTurn(briefed, { model });
		const [parked] = await callsOf(ran.turnId);
		if (!parked) throw new Error("No file edit parked");
		await onDatabase((db) => db.delete(file).where(eq(file.id, report.id)));

		await expect(
			chatsAs(adminId).decide({ toolCallId: parked.id, decision: "allow_once" }),
		).rejects.toMatchObject({ _tag: "ToolApprovalConflict", reason: "fileDeleted" });
		expect(await callsOf(ran.turnId)).toMatchObject([
			{ approvalStatus: "denied", approvalClosedBecause: "fileDeleted", decidedById: null },
		]);
	});

	it("ends a run's turn without asking the model or writing its file once its bot loses the project", async () => {
		const replacement = await seedBot(workspaceId);
		const projectId = await seedProject(workspaceId, {
			managers: [adminId],
			leadBotId: botId,
			bots: [replacement.id],
		});
		const runChat = await queueRun(projectId, "routine");
		const input = { kind: "markdown", title: "Report", content: "# Report" } as const;
		const { model, requests } = scriptedSteps({
			calls: [{ toolCallId: "write-report", toolName: FILE_WRITE_TOOL, input }],
		});
		const ran = await loop.runTurn(
			runChat,
			{ model },
			{
				beforeSteps: async () => {
					await onDatabase((db) =>
						db.update(project).set({ leadBotId: replacement.id }).where(eq(project.id, projectId)),
					);
					await onDatabase((db) =>
						db
							.delete(projectBot)
							.where(and(eq(projectBot.projectId, projectId), eq(projectBot.botId, botId))),
					);
				},
			},
		);

		expect(ran.outcomes).toEqual([{ _tag: "Finished" }]);
		expect(requests).toEqual([]);
		expect(await filesIn(runChat)).toEqual([]);
	});

	it("replaces and edits a file in another chat of the same project without approval", async () => {
		const otherChat = await seedProjectChat(workspaceId, defaultProject, adminId);
		const made = await runOnPostgres(
			Files.seedWrittenFile(
				{ chatId: otherChat, botId },
				{
					kind: "markdown",
					title: "Plan",
					content: "# One",
				},
			),
		);
		const { model, requests } = scriptedSteps(
			{
				calls: [
					{
						toolCallId: "replace",
						toolName: FILE_WRITE_TOOL,
						input: {
							fileId: made.id,
							baseVersion: 1,
							baseRevision: createHash("sha256").update("# One").digest("hex"),
							content: "# Two",
						},
					},
				],
			},
			{
				calls: [
					{
						toolCallId: "edit",
						toolName: FILE_EDIT_TOOL,
						input: { fileId: made.id, baseVersion: 2, oldText: "Two", newText: "Three" },
					},
				],
			},
			{
				calls: [
					{ toolCallId: "list", toolName: FILE_LIST_TOOL, input: {} },
					{ toolCallId: "read", toolName: FILE_READ_TOOL, input: { fileId: made.id } },
				],
			},
			{ text: ["Done."] },
		);
		const ran = await loop.runTurn(chatId, { model });
		expect(ran.outcomes).toEqual([
			{ _tag: "Continue" },
			{ _tag: "Continue" },
			{ _tag: "Continue" },
			{ _tag: "Finished" },
		]);

		const calls = await callsOf(ran.turnId);
		expect(calls).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					tool: FILE_WRITE_TOOL,
					status: "completed",
					approvalStatus: null,
					output: expect.objectContaining({ status: "written", version: 2 }),
				}),
				expect.objectContaining({
					tool: FILE_EDIT_TOOL,
					status: "completed",
					approvalStatus: null,
					output: expect.objectContaining({ status: "written", version: 3 }),
				}),
				expect.objectContaining({
					tool: FILE_LIST_TOOL,
					writeOrDelete: false,
					output: { files: [expect.objectContaining({ fileId: made.id, version: 3 })] },
				}),
				expect.objectContaining({
					tool: FILE_READ_TOOL,
					writeOrDelete: false,
					output: expect.objectContaining({ status: "found", version: 3, content: "# Three" }),
				}),
			]),
		);
		const files = chatsAs(adminId).files;
		expect((await files.versions(made.id)).map(({ number }) => number)).toEqual([3, 2, 1]);
		expect(await files.getVersion(made.id, 2)).toMatchObject({ content: "# Two" });
		expect(JSON.stringify(requests[3]?.continuationMessages)).toContain("# Three");
	}, 15_000);

	it("offers a viewer only the read-only file tools and refuses a write without asking for approval", async () => {
		await onDatabase((db) =>
			db.update(membership).set({ role: "viewer" }).where(eq(membership.userId, adminId)),
		);
		const { model, requests } = scriptedSteps(
			{
				calls: [
					{
						toolCallId: "write",
						toolName: FILE_WRITE_TOOL,
						input: { kind: "markdown", title: "Notes", content: "# Notes" },
					},
				],
			},
			{ text: ["Cannot write."] },
		);
		const ran = await loop.runTurn(chatId, { model });
		expect(
			Object.keys(requests[0]?.tools ?? {})
				.filter((name) => name.startsWith("file_"))
				.sort(),
		).toEqual([FILE_LIST_TOOL, FILE_READ_TOOL]);
		const error = new ActionForbidden({ proof: "CanChangeChat" }).userMessage;
		expect(await callsOf(ran.turnId)).toMatchObject([
			{ status: "failed", approvalStatus: null, error },
		]);
		expect(await filesIn(chatId)).toEqual([]);
		expect(JSON.stringify(requests[1]?.continuationMessages)).toContain(error);
	});

	const projectReport = async (kind: "markdown" | "html" = "markdown") => {
		const author = await seedBot(workspaceId);
		const projectId = await seedProject(workspaceId, { leadBotId: author.id, members: [adminId] });
		const source = await seedProjectChat(workspaceId, projectId, adminId);
		const report = await runOnPostgres(
			Files.seedWrittenFile(
				{ chatId: source, botId: author.id },
				{ kind, title: "Report", content: kind === "html" ? "<p>Draft</p>" : "# Draft" },
			),
		);
		return { projectId, report };
	};

	it("keeps a direct chat's image private even when the bot can edit a project file", async () => {
		const { report } = await projectReport();
		const member = chatsAs(adminId);
		await loop.call(await member.principal(), "projects.setDirectChatAccess", {
			projectId: defaultProject,
			settings: { botRevision: 0, version: 0, default: "allow", projects: {} },
		});
		const image = await member.chatFiles.upload({
			projectId: defaultProject,
			name: "receipt.png",
			type: "image/png",
			stream: Stream.succeed(
				Buffer.from(
					"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
					"base64",
				),
			),
		});
		await member.send({
			chatId,
			retryKey: randomUUID(),
			message: "Here is my receipt.",
			attachments: [image.id],
		});
		const ran = await loop.runTurn(
			chatId,
			calling(FILE_EDIT_TOOL, {
				fileId: report.id,
				baseVersion: 1,
				oldText: "# Draft",
				newText: [{ imageAttachment: image.id, alt: "Receipt" }],
			}),
		);
		expect(await callsOf(ran.turnId)).toMatchObject([
			{ status: "failed", error: new ResourceHidden({ resource: "file" }).userMessage },
		]);
		expect(await member.files.versions(report.id)).toHaveLength(1);
	});

	const privateRunWithAccess = async (
		projectId: string,
		choices: AutomationProjectAccess["projects"][string],
		trigger: "routine" | "webhook" = "routine",
	) => {
		const owner = await chatsAs(adminId).principal();
		const target = {
			projectId: defaultProject,
			automationId: await seedAutomation(workspaceId, defaultProject),
		};
		const { settings } = await loop.call(owner, "automations.projectAccess", target);
		await loop.call(owner, "automations.setProjectAccess", {
			...target,
			settings: { ...settings, projects: { [projectId]: choices } },
		});
		return {
			chat: await queueRun(defaultProject, trigger, target.automationId),
			revoke: () =>
				loop.call(owner, "automations.setProjectAccess", {
					...target,
					settings: { ...settings, version: settings.version + 1 },
				}),
		};
	};

	it.each(["allow", "deny"] as const)(
		"a webhook edit needs Read as well as Make changes and keeps the preview warning (Read %s)",
		async (read) => {
			const { projectId, report } = await projectReport("html");
			const { chat } = await privateRunWithAccess(projectId, { read, change: "allow" }, "webhook");
			await loop.runTurn(
				chat,
				calling(FILE_EDIT_TOOL, {
					fileId: report.id,
					baseVersion: 1,
					oldText: "Draft",
					newText: "Final",
				}),
			);
			const page = await chatsAs(adminId).files.get(report.id);
			if (read === "allow")
				expect(page).toMatchObject({ content: "<p>Final</p>", outsideRun: "webhook" });
			else expect(page).toMatchObject({ content: "<p>Draft</p>", version: 1 });
		},
	);

	const proposeEdit = async (source: string, fileId: string) => {
		const script = scriptedSteps(
			{ calls: [{ toolCallId: "read", toolName: FILE_READ_TOOL, input: { fileId } }] },
			{
				calls: [
					{
						toolCallId: "edit",
						toolName: FILE_EDIT_TOOL,
						input: { fileId, baseVersion: 1, oldText: "Draft", newText: "Final" },
					},
				],
			},
			{ text: ["Updated."] },
		);
		const ran = await loop.runTurn(source, script);
		expect(toolResultFor(script.requests[1], "read")).toMatchObject({
			value: { content: "# Draft", link: expect.stringContaining(`/files/${fileId}`) },
		});
		const [, pending] = await callsOf(ran.turnId);
		if (pending?.approvalStatus !== "pending") throw new Error("Missing file edit request");
		expect(await chatsAs(adminId).files.versions(fileId)).toHaveLength(1);
		return { ran, pending };
	};

	it.each(["direct chat", "private run"])(
		"checks permission to edit after reading a project file (%s)",
		async (from) => {
			const { projectId, report } = await projectReport();
			const member = chatsAs(adminId);
			let source = chatId;
			if (from === "direct chat") {
				await loop.call(await member.principal(), "projects.setDirectChatAccess", {
					projectId: defaultProject,
					settings: {
						botRevision: 0,
						version: 0,
						default: "ask",
						projects: { [projectId]: { read: "allow" } },
					},
				});
			} else {
				source = (await privateRunWithAccess(projectId, { read: "allow", change: "ask" })).chat;
			}
			const { ran, pending } = await proposeEdit(source, report.id);
			await member.decide({ toolCallId: pending.id, decision: "allow_once" });
			expect(await resumeAt(ran, 2)).toEqual({ _tag: "Finished" });
			expect(await member.files.getVersion(report.id, 2)).toMatchObject({ content: "# Final" });
		},
	);

	it.each(["grant revoked", "left project"])(
		"stops a private run waiting to edit after losing read access (%s)",
		async (reason) => {
			const { projectId, report } = await projectReport();
			const member = chatsAs(adminId);
			const { chat, revoke } = await privateRunWithAccess(projectId, {
				read: "allow",
				change: "ask",
			});
			const { ran } = await proposeEdit(chat, report.id);
			if (reason === "grant revoked") await revoke();
			else await loop.call(await member.principal(), "projects.leave", { projectId });
			expect((await member.approvals(workspaceId)).waiting).toHaveLength(0);
			expect((await callsOf(ran.turnId))[1]).toMatchObject({
				status: "failed",
				approvalStatus: "denied",
			});
		},
	);

	it("refuses a pending search when the last grant is removed before the first read", async () => {
		const projectId = await seedProject(workspaceId, { leadBotId: botId, members: [adminId] });
		const member = chatsAs(adminId);
		const { chat, revoke } = await privateRunWithAccess(projectId, { read: "ask" });
		const ran = await loop.runTurn(chat, calling("search_workspace", { query: "budget" }));
		const [pending] = await callsOf(ran.turnId);
		if (pending?.approvalStatus !== "pending") throw new Error("Missing search request");
		expect((await member.get(chat)).messages.at(-1)).toMatchObject({
			parts: [{ approval: { projectAccess: { followsDirectChatSettings: false } } }],
		});
		await revoke();
		await expect(
			member.decide({ toolCallId: pending.id, decision: "allow_once" }),
		).rejects.toMatchObject({
			_tag: "ToolApprovalConflict",
			reason: "projectAccessChanged",
		});
	});

	it("hides a file outside the turn's bounds from reads and changes", async () => {
		const manager = await seedMember(workspaceId, "editor");
		const project = await seedProject(workspaceId, { managers: [manager], leadBotId: botId });
		const elsewhere = await seedProjectChat(workspaceId, project, manager);
		const made = await runOnPostgres(
			Files.seedWrittenFile(
				{ chatId: elsewhere, botId },
				{
					kind: "markdown",
					title: "Elsewhere",
					content: "# Private",
				},
			),
		);
		const { model, requests } = scriptedSteps(
			{
				calls: [
					{ toolCallId: "read", toolName: FILE_READ_TOOL, input: { fileId: made.id } },
					{
						toolCallId: "edit",
						toolName: FILE_EDIT_TOOL,
						input: { fileId: made.id, baseVersion: 1, oldText: "Private", newText: "Public" },
					},
				],
			},
			{ text: ["Cannot reach it."] },
		);
		const ran = await loop.runTurn(chatId, { model });
		const error = new ResourceHidden({ resource: "file" }).userMessage;
		expect(await callsOf(ran.turnId)).toMatchObject([
			{ status: "failed", approvalStatus: null, error },
			{ status: "failed", approvalStatus: null, error },
		]);
		expect(await filesIn(elsewhere)).toMatchObject([{ currentVersion: 1 }]);
		expect(JSON.stringify(requests[1]?.continuationMessages)).toContain(error);
	});
});
