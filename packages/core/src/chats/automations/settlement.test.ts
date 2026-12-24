import { chatStream, type WrittenFilePart } from "@sugabots/contracts";
import { type UserText, userText } from "@sugabots/errors";
import { eq } from "drizzle-orm";
import { Cause, Context, Effect, Layer, Logger, Stream } from "effect";
import { WorkflowEngine } from "effect/workflow";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
	seedMessage,
	seedModelProvider,
	seedProjectChat,
} from "../../authentication/seed.test-support.ts";
import { SystemWorkAuthentication } from "../../authentication/system-work.ts";
import { askerColumns } from "../../authentication/turn-facts.ts";
import { beforeCommit, type Database, query, transaction } from "../../database/database.ts";
import type { CommittedEvent } from "../../database/events/outbox.ts";
import {
	automationRun,
	bot,
	botManager,
	laneRequest,
	message,
	placedChat,
	project,
	projectBot,
	toolCall,
	turn,
} from "../../database/schema.ts";
import {
	closeDatabase,
	holdTransaction,
	onDatabase,
	onPostgres,
	runOnPostgres,
} from "../../database/testing.ts";
import { createTestUser } from "../../database/workspace.test-support.ts";
import { Files } from "../../files/files.ts";
import { asMember, signedIn } from "../../operations/chats/testing.ts";
import { servedOperations } from "../../operations/testing.ts";
import { unimplemented } from "../../testing.ts";
import { Lanes } from "../../workflows/lanes.ts";
import { ChatEvents } from "../chat-events.ts";
import { ChatEvent } from "../events.ts";
import { seedChat } from "../seed.test-support.ts";
import { chatServicesForTests } from "../testing.ts";
import {
	AUTOMATION_RUN_ENDED,
	asTheLoop,
	completeTurn,
	endTurn,
	modelPrompt,
	type OpenedTurnForTests,
	parkTurn,
	prepareTurn,
	queueTurnForTests,
	recordToolCall,
	releaseTurn,
	runningTurns,
	runOver,
	ToolCallStore,
	type TurnRun,
	TurnRuns,
	TurnStore,
	turnLane,
	turnRunFor,
	writeReply,
} from "../turns/testing.ts";
import { Turns } from "../turns/turns.ts";
import { Automation, automationWorkflow } from "./automation.workflow.ts";
import { AutomationRunner } from "./automation-runner.ts";
import { AutomationSettlement } from "./settlement.ts";
import { automationStepsLayer } from "./steps.ts";
import {
	anAutomationAdmin,
	automationsAs,
	finishTurnsIn,
	manualRunsOver,
	releaseRun,
	type StartRun,
	startRunning,
} from "./testing.ts";

/**
 * Automation settlement against Postgres, driven by the events that settle a
 * run, as the services and workflows emit them.
 */
describe.skipIf(!process.env.DATABASE_URL)("automation settlement, against Postgres", async () => {
	let delivered: CommittedEvent[] = [];
	const bus = {
		publishCommitted: async (events: CommittedEvent[]) => {
			delivered.push(...events);
		},
	};
	const services = await chatServicesForTests(bus);
	const call = await servedOperations({ chats: services });
	const { emit } = Context.get(services, ChatEvents.Service);
	const manualRunsAs = await manualRunsOver(services);
	/** As an admin of the automations' workspace. */
	let automations: ReturnType<typeof automationsAs>;
	/** Starting runs by hand, as that admin. */
	let runByHand: StartRun;
	const { settleRun, failRun } = Context.get(services, AutomationSettlement.Service);
	const settlement = onPostgres({ settleRun, failRun });
	const runner = onPostgres(Context.get(services, AutomationRunner.Service));
	const drive = runOver(services);
	const runs = onPostgres(Context.get(services, TurnRuns.Service));
	/** Emits `events` in a transaction of their own, as a service would. */
	const announce = (...events: ChatEvent[]) => runOnPostgres(transaction(emit(events)));
	/** An event ending the run's own bot's turn in `chatId` early, as `outcome`. */
	const ended = (chatId: string, outcome: Turns.Ended) =>
		ChatEvent.TurnAbandoned({
			chatId,
			botId,
			triggerMessageId: crypto.randomUUID(),
			reason: "automation",
			outcome,
		});
	const failed = (error: UserText): Turns.Ended => ({ state: "failed", error });
	const executionOf = async (runId: string) => {
		const [row] = await onDatabase((db) =>
			db.select().from(automationRun).where(eq(automationRun.id, runId)),
		);
		return row;
	};
	let workspaceId: string;
	let botId: string;
	let ownProjectId: string;
	/** A project members made, which the automation bot leads. */
	let projectId: string;
	let memberId: string;

	afterAll(async () => {
		await closeDatabase();
	});

	beforeEach(async () => {
		delivered = [];
		({ workspaceId, botId, memberId, ownProjectId, projectId } = await anAutomationAdmin());
		automations = automationsAs(call, memberId);
		runByHand = manualRunsAs(memberId);
	});

	/**
	 * An automation of the project `inProject`, the bot's own by default, with
	 * one accepted manual trigger, whose run has started and asked for its turn.
	 */
	async function aRunningRun(inProject = ownProjectId) {
		const created = await automations.create(
			{ projectId: inProject },
			{
				name: `Settlement ${crypto.randomUUID()}`,
				instructions: "Complete the delegated work.",
				triggers: [{ kind: "webhook" }],
			},
		);
		const requestId = crypto.randomUUID();
		const accepted = await runByHand({
			projectId: inProject,
			automationId: created.automation.id,
			requestId,
		});
		const started = await startRunning(runner, created.automation.id);
		if (started.execution.id !== accepted.runId) {
			throw new Error("Could not start settlement test execution");
		}
		return { accepted, run: started.run };
	}

	/** `count` new bots, each added to the project as a helper the run's bot can ask. */
	async function addHelpers(count: number) {
		await seedModelProvider(workspaceId, { models: [{ modelId: "test/model" }] });
		const helpers = await onDatabase((db) =>
			db
				.insert(bot)
				.values(
					Array.from({ length: count }, (_, index) => ({
						workspaceId,
						name: `Helper Bot ${index + 1}`,
						handle: `helper-${crypto.randomUUID()}`,
						color: "rose" as const,
						eyes: "dot" as const,
						model: "test/model",
						createdById: memberId,
					})),
				)
				.returning(),
		);
		await onDatabase((db) =>
			db
				.insert(projectBot)
				.values(helpers.map((helper) => ({ workspaceId, projectId, botId: helper.id }))),
		);
		return helpers;
	}

	/**
	 * A running run of a project's automation whose bot asked `count` other
	 * bots of the project for help: its asking turn is done, with the reply
	 * that mentioned them, and each helper's turn on that reply is asked for in
	 * the run's chat, holding its lane, as the run's own turn workflow still
	 * holds its.
	 */
	async function aRunWithHelpers(count: number) {
		const { accepted, run } = await aRunningRun(projectId);
		const helpers = await addHelpers(count);
		const [runningTurn] = await runOnPostgres(runningTurns(accepted.chatId));
		if (!runningTurn) throw new Error("The run asked for no turn");
		const asking = await replyIn(
			runningTurn,
			`${helpers.map(({ handle }) => `@${handle}`).join(" ")} Complete the delegated work.`,
		);
		const running = await runOnPostgres(runningTurns(accepted.chatId));
		const helperTurns = helpers.map((helper) =>
			running.find(({ request }) => request.botId === helper.id),
		);
		if (helperTurns.some((helperTurn) => !helperTurn)) {
			throw new Error("Could not create settlement test active work");
		}
		return {
			accepted,
			run,
			askingTurnId: asking.turnId,
			askingMessageId: asking.replyMessageId,
			helpers,
			runningTurn,
			helperTurns: helperTurns.filter((helperTurn) => helperTurn !== undefined),
		};
	}

	/** `aRunWithHelpers` with one helper. */
	async function aRunWithHelper() {
		const fixture = await aRunWithHelpers(1);
		const [helper] = fixture.helpers;
		const [helperTurn] = fixture.helperTurns;
		if (!helper || !helperTurn) throw new Error("Could not create settlement test helper");
		return { ...fixture, helper, helperTurn };
	}

	/**
	 * `aRunWithHelper`, with a member's message in the run's chat waiting for
	 * the run's bot, behind the run's own turn, whose workflow still holds the lane.
	 */
	async function aMemberWaitingInARun() {
		const fixture = await aRunWithHelper();
		const question = await asMember(call, memberId).send({
			chatId: fixture.accepted.chatId,
			retryKey: crypto.randomUUID(),
			message: "What have you found so far?",
		});
		return { ...fixture, question };
	}

	/** The member's turn on the fixture's message, started as the run's own turn frees its lane. */
	async function theMembersTurn(fixture: Awaited<ReturnType<typeof aMemberWaitingInARun>>) {
		await runOnPostgres(releaseTurn(fixture.runningTurn));
		const membersTurn = (await runOnPostgres(runningTurns(fixture.accepted.chatId))).find(
			({ request }) => request.triggerMessageId === fixture.question.id,
		);
		if (!membersTurn) throw new Error("The member's turn did not start");
		return membersTurn;
	}

	const turnOf = async (turnId: string) => {
		const [row] = await onDatabase((db) => db.select().from(turn).where(eq(turn.id, turnId)));
		return row;
	};

	/** The helper's or hand-back's running turn `run` replies `content` and ends, with its lane still held. */
	async function replyIn(run: TurnRun, content: string) {
		const prepared = await drive(prepareTurn(run));
		await drive(completeTurn(prepared, content));
		return prepared;
	}

	/**
	 * Ends the run's turn with `content` as its reply, which completes the run,
	 * after it wrote each of `writes` with `file_write`, in order.
	 */
	async function replyAndFinish(
		chatId: string,
		content: string,
		writes: readonly Omit<WrittenFilePart, "type">[] = [],
	) {
		const [turnRun] = await runOnPostgres(runningTurns(chatId));
		if (!turnRun) throw new Error("The run asked for no turn");
		const prepared = await drive(prepareTurn(turnRun));
		await writeFilesIn(prepared, writes);
		// Freed first, so completing the turn finishes the run's work.
		await runOnPostgres(releaseTurn(turnRun));
		// Completed as it stands, text or none: what settlement makes of a reply is the case here.
		await drive(
			asTheLoop(prepared, (runsTurn) =>
				Effect.gen(function* () {
					const turns = yield* TurnStore.Service;
					const { checkpoint } = yield* turns.current(runsTurn);
					yield* turns.keepReply(runsTurn, {
						content,
						toolCalls: checkpoint?.reply.toolCalls ?? [],
					});
					yield* turns.complete(runsTurn, { contextCapacity: 128_000, readKeptFrom: null });
				}),
			),
		);
	}

	const reportFile = async (chatId: string, title: string) => {
		const { id, ...written } = await runOnPostgres(
			Files.seedWrittenFile({ chatId, botId }, { title, kind: "markdown", content: "# Report" }),
		);
		return { fileId: id, ...written };
	};

	async function writeFilesIn(
		prepared: OpenedTurnForTests,
		writes: readonly Omit<WrittenFilePart, "type">[],
	) {
		for (const written of writes) {
			const id = await drive(
				recordToolCall(prepared, {
					toolCallId: `sdk-${crypto.randomUUID()}`,
					tool: "file_write",
					input: {},
					writeOrDelete: true,
				}),
			);
			await drive(
				asTheLoop(prepared, (runsTurn) =>
					Effect.flatMap(ToolCallStore.Service, (calls) =>
						calls.close(runsTurn, id, { output: { status: "written", ...written } }),
					),
				),
			);
		}
	}

	async function anEarlierTurnWrote(
		chatId: string,
		writes: readonly Omit<WrittenFilePart, "type">[],
	) {
		const [earlier] = await runOnPostgres(runningTurns(chatId));
		if (!earlier) throw new Error("The run asked for no turn");
		const prepared = await drive(prepareTurn(earlier));
		await writeFilesIn(prepared, writes);
		const [run] = await onDatabase((db) =>
			db
				.select({ id: automationRun.id })
				.from(automationRun)
				.where(eq(automationRun.chatId, chatId)),
		);
		if (!run) throw new Error("The run is missing");
		const followUp = await seedMessage(chatId, { run: run.id, triggerKind: "manual" });
		await runOnPostgres(
			queueTurnForTests({
				chatId,
				botId,
				triggerMessageId: followUp,
				reason: "automation",
			}),
		);
		await drive(completeTurn(prepared, "Earlier work."));
		await runOnPostgres(releaseTurn(earlier));
	}

	/** The messages posted as the run's result, which open the run. */
	const resultsOf = (runId: string) =>
		onDatabase((db) =>
			db
				.select({
					message,
					chatKind: placedChat.kind,
					rootChatId: placedChat.rootChatId,
				})
				.from(message)
				.innerJoin(placedChat, eq(placedChat.id, message.chatId))
				.where(eq(message.runId, runId)),
		);

	/** Marks the fixture's asking turn as running again, as a workflow holding it would. */
	const runAgain = (turnId: string) =>
		onDatabase((db) =>
			db.update(turn).set({ status: "running", finishedAt: null }).where(eq(turn.id, turnId)),
		);

	it("fails a run whose workflow failed at once, while its turn still runs, so the next run can start", async () => {
		const created = await automations.create(
			{ projectId: ownProjectId },
			{
				name: "Failing run",
				instructions: "Do the work.",
				triggers: [{ kind: "webhook" }],
			},
		);
		const accepted = [];
		for (let run = 0; run < 2; run++) {
			const requestId = crypto.randomUUID();
			accepted.push(
				await runByHand({
					projectId: ownProjectId,
					automationId: created.automation.id,
					requestId,
				}),
			);
		}
		const first = await startRunning(runner, created.automation.id);

		await settlement.failRun(first.run);
		await runOnPostgres(releaseRun(first.run));

		expect(await executionOf(first.execution.id)).toMatchObject({
			state: "failed",
			error: expect.stringContaining("The automation run stopped unexpectedly. Reference: "),
			finishedAt: expect.any(Date),
		});
		const next = await startRunning(runner, created.automation.id);
		expect(next.execution).toMatchObject({ id: accepted[1]?.runId, state: "running" });
	});

	it("fails a run whose workflow failed before starting it", async () => {
		const created = await automations.create(
			{ projectId: ownProjectId },
			{
				name: "Never started",
				instructions: "Do the work.",
				triggers: [{ kind: "webhook" }],
			},
		);
		const requestId = crypto.randomUUID();
		const accepted = await runByHand({
			projectId: ownProjectId,
			automationId: created.automation.id,
			requestId,
		});

		await settlement.failRun({ automationId: created.automation.id, runId: accepted.runId });

		expect(await executionOf(accepted.runId)).toMatchObject({
			state: "failed",
			error: expect.stringContaining("The automation run stopped unexpectedly. Reference: "),
		});
	});

	it("shows members the logged reference when the automation workflow dies", async () => {
		const { automation } = await automations.create(
			{ projectId: ownProjectId },
			{ name: "Stopped run", instructions: "Do the work.", triggers: [] },
		);
		const { runId, chatId } = await runByHand({
			projectId: ownProjectId,
			automationId: automation.id,
			requestId: crypto.randomUUID(),
		});
		const defect = new Error("Automation could not start");
		const logged: unknown[] = [];
		const logger = Logger.make(({ message, cause }) => {
			if (Cause.squash(cause) === defect) logged.push(message);
		});
		const workflow = automationWorkflow.layer.pipe(
			Layer.provide(automationStepsLayer),
			Layer.provide(
				unimplemented(AutomationRunner.Service, { startRun: () => Effect.die(defect) }),
			),
			Layer.provide(Layer.succeedContext(services)),
			Layer.provide(Lanes.layerFor([Automation])),
			Layer.provideMerge(WorkflowEngine.layerMemory),
			Layer.provideMerge(Logger.layer([logger])),
		);
		const payload = { automationId: automation.id, runId };
		await runOnPostgres(
			Effect.flatMap(WorkflowEngine.WorkflowEngine, (engine) =>
				engine.execute(Automation, {
					executionId: Lanes.executionId(Automation, payload),
					payload,
				}),
			).pipe(Effect.provide(workflow)),
		);

		const { automationRun } = await asMember(call, memberId).get(chatId);
		expect(automationRun).toMatchObject({
			state: "failed",
			error: expect.stringMatching(
				/^The automation run stopped unexpectedly\. Reference: [0-9a-f]+\.$/,
			),
		});
		const referenceId = automationRun?.error?.match(/Reference: ([0-9a-f]+)\.$/)?.[1];
		expect(logged).toEqual([expect.arrayContaining([expect.objectContaining({ referenceId })])]);
	});

	it.each([
		{ outcome: failed(userText`Model failed`) },
		{ outcome: { state: "cancelled" } as const },
	])(
		"ends a run early as $outcome.state despite a helper's turn still to run",
		async ({ outcome }) => {
			const fixture = await aRunWithHelper();
			// Asked for while the first turn runs, so it waits in the lane.
			await runOnPostgres(
				queueTurnForTests({
					chatId: fixture.accepted.chatId,
					botId,
					triggerMessageId: crypto.randomUUID(),
					reason: "automation",
				}),
			);

			await announce(ended(fixture.accepted.chatId, outcome));

			const waitingTurns = await onDatabase((db) =>
				db
					.select()
					.from(laneRequest)
					.where(eq(laneRequest.laneKey, turnLane({ chatId: fixture.accepted.chatId, botId }))),
			);
			expect(await executionOf(fixture.accepted.runId)).toMatchObject({
				state: outcome.state,
				error: outcome.state === "failed" ? outcome.error : null,
				finishedAt: expect.any(Date),
			});
			expect(waitingTurns).toEqual([]);
			// The helper's turn is refused once its workflow starts it.
			expect(await runs.open(fixture.helperTurn)).toMatchObject({
				_tag: "NotRunnable",
				reason: AUTOMATION_RUN_ENDED,
			});
		},
	);

	/** Hold a turn as a concurrent write would. Let the operation finish and report whether it waited. */
	async function withLockedTurn(turnId: string, start: () => Promise<unknown>) {
		const holder = holdTransaction(
			query((db) => db.select({ id: turn.id }).from(turn).where(eq(turn.id, turnId)).for("update")),
		);
		await holder.held;
		const observation = new AbortController();
		const work = Promise.resolve().then(start);
		const outcome = await Promise.race([
			work.then(() => "finished"),
			holder.waitForWaiters(1, observation.signal).then(() => "waiting"),
		]).finally(async () => {
			observation.abort();
			await holder.release();
		});
		await work;
		return outcome;
	}

	it.each(["stop run", "delete automation", "delete bot"] as const)(
		"stops a busy helper and keeps run messages on %s",
		async (action) => {
			const { accepted, run, helperTurn, askingMessageId } = await aRunWithHelper();
			const helper = await drive(prepareTurn(helperTurn));
			const admin = await signedIn(memberId);
			if (action === "delete bot")
				await onDatabase((db) => db.insert(botManager).values({ workspaceId, botId, memberId }));
			await withLockedTurn(helper.turnId, () => {
				switch (action) {
					case "stop run":
						return call(admin, "automations.stopRun", { projectId, runId: run.runId });
					case "delete bot":
						return call(admin, "bots.remove", { botId });
					case "delete automation":
						return call(admin, "automations.remove", { projectId, automationId: run.automationId });
				}
			});

			expect(await runs.standing(helper.turnId)).toEqual({ _tag: "StopRequested" });
			await expect(
				drive(
					recordToolCall(helper, {
						toolCallId: "send-after-deletion",
						tool: "send_report",
						input: {},
						writeOrDelete: true,
					}),
				),
			).rejects.toMatchObject({ _tag: "TurnEnded" });
			await drive(endTurn(helper, { kind: "cancelled" }));
			expect(await executionOf(run.runId)).toMatchObject({ state: "cancelled" });
			const page = await asMember(call, memberId).messages(accepted.chatId);
			expect(page.items).toContainEqual({
				kind: "message",
				message: expect.objectContaining({ id: askingMessageId }),
			});
		},
	);

	it("keeps a Viewer's interrupt to one eligible helper while a Contributor can stop the run", async () => {
		const { id: viewer } = await createTestUser(
			{ name: "Viewer" },
			{ workspaceId, role: "viewer" },
		);
		const { id: contributor } = await createTestUser(
			{ name: "Contributor" },
			{ workspaceId, role: "editor" },
		);
		const admin = await signedIn(memberId);
		for (const memberId of [viewer, contributor]) {
			await call(admin, "projects.addMember", { projectId, memberId });
		}
		const { accepted, helperTurns } = await aRunWithHelpers(2);
		const [first, second] = await Promise.all(helperTurns.map((run) => drive(prepareTurn(run))));
		if (!first || !second) throw new Error("Missing helpers");
		const { chatId, runId } = accepted;
		await asMember(call, viewer).interruptTurn({ chatId, turnId: first.turnId });
		await drive(endTurn(first, { kind: "cancelled" }));
		// A stale interrupt of the ended reply cannot cancel its siblings either.
		await asMember(call, contributor).interruptTurn({ chatId, turnId: first.turnId });
		expect(await runs.standing(second.turnId)).toMatchObject({ _tag: "Running" });
		expect(await executionOf(runId)).toMatchObject({
			state: "running",
			pendingTerminalState: null,
		});

		await asMember(call, contributor).interruptTurn({ chatId, turnId: second.turnId });
		await drive(endTurn(second, { kind: "cancelled" }));
		expect(await executionOf(runId)).toMatchObject({ state: "cancelled" });
	});

	it("settles without waiting on the Compaction bot compacting the run's chat", async () => {
		const { accepted, run } = await aRunningRun();
		await finishTurnsIn(accepted.chatId);
		const [triggerMessage] = await onDatabase((db) =>
			db.select({ id: message.id }).from(message).where(eq(message.chatId, accepted.chatId)),
		);
		if (!triggerMessage) throw new Error("Settlement test trigger message is missing");
		const compactionChat = await onDatabase((db) =>
			seedChat(db, {
				workspaceId,
				kind: "system_chat",
				botId,
				systemBotKey: "compact",
				title: "Compaction",
				servedChatId: accepted.chatId,
			}),
		);
		await onDatabase((db) =>
			db.insert(turn).values({
				chatId: compactionChat.id,
				botId,
				triggerMessageId: triggerMessage.id,
				status: "running",
				model: "test/model",
				startedAt: new Date(),
				...askerColumns({
					chatId: compactionChat.id,
					botId: botId,
					triggerMessageId: triggerMessage.id,
				}),
			}),
		);

		expect(await settlement.settleRun(run)).toBe(true);
	});

	it("keeps a run going while a bot it asked for help still has a turn to take", async () => {
		const fixture = await aRunWithHelper();
		await runOnPostgres(releaseTurn(fixture.runningTurn));

		expect(await settlement.settleRun(fixture.run)).toBe(false);
		expect(await executionOf(fixture.accepted.runId)).toMatchObject({
			state: "running",
			finishedAt: null,
		});
	});

	it("asks for the hand-back as the last helper's turn ends, so the run doesn't settle while their lanes are freed", async () => {
		const fixture = await aRunWithHelpers(2);
		await runOnPostgres(releaseTurn(fixture.runningTurn));
		for (const helperTurn of fixture.helperTurns) await replyIn(helperTurn, "Done my part.");

		for (const helperTurn of fixture.helperTurns) {
			await runOnPostgres(releaseTurn(helperTurn));
			expect(await settlement.settleRun(fixture.run)).toBe(false);
		}

		expect(
			(await runOnPostgres(runningTurns(fixture.accepted.chatId))).map(({ request }) => request),
		).toEqual([
			{
				chatId: fixture.accepted.chatId,
				botId,
				triggerMessageId: fixture.askingMessageId,
				reason: "hand_back",
			},
		]);
	});

	it("keeps a run going when a helper's turn fails, and ends it as its own bot's hand-back does, which is told of the failure", async () => {
		const fixture = await aRunWithHelpers(2);
		await runOnPostgres(releaseTurn(fixture.runningTurn));
		const [failing, answering] = fixture.helperTurns;
		if (!failing || !answering) throw new Error("fixture");

		const failed = await drive(prepareTurn(failing));
		await drive(
			endTurn(failed, { kind: "failed", userMessage: userText`Model failed`, mayRunAgain: false }),
		);
		await runOnPostgres(releaseTurn(failing));
		expect(await executionOf(fixture.accepted.runId)).toMatchObject({
			state: "running",
			pendingTerminalState: null,
		});
		await replyIn(answering, "Done my part.");
		await runOnPostgres(releaseTurn(answering));

		const [handBack] = await runOnPostgres(runningTurns(fixture.accepted.chatId));
		if (!handBack) throw new Error("No hand-back was asked for");
		const prepared = await drive(prepareTurn(handBack));
		expect(prepared.context.helpersWithoutReply).toEqual([
			{
				name: "Helper Bot 1",
				handle: fixture.helpers[0]?.handle,
				ended: { state: "failed", error: userText`Model failed` },
			},
		]);
		await runOnPostgres(releaseTurn(handBack));
		await drive(completeTurn(prepared, "All done, bar one part."));
		expect(await executionOf(fixture.accepted.runId)).toMatchObject({ state: "completed" });
	});

	it("settles a run once its helper's lane is free, when the helper took no turn", async () => {
		const fixture = await aRunWithHelper();
		await runOnPostgres(releaseTurn(fixture.runningTurn));
		expect(await settlement.settleRun(fixture.run)).toBe(false);

		await runOnPostgres(releaseTurn(fixture.helperTurn));
		await announce(ChatEvent.LaneReleased(fixture.helperTurn.request));

		// No helper's turn ever ran, so its asking bot is owed no hand-back.
		expect(await executionOf(fixture.accepted.runId)).toMatchObject({ state: "completed" });
	});

	it("tells the workflows of waiting turns to stop once a run ending early commits", async () => {
		const fixture = await aRunWithHelper();
		await onDatabase((db) =>
			db
				.update(turn)
				.set({ status: "waiting", executionId: "workflow-execution" })
				.where(eq(turn.chatId, fixture.accepted.chatId)),
		);
		const sentBeforeCommit: number[] = [];
		const cancel = vi.fn((_owner: string) => Effect.void);
		const ending = await chatServicesForTests(bus, {
			decide: () => Effect.void,
			withdraw: () => Effect.void,
			cancel,
		});

		await runOnPostgres(
			transaction(
				Effect.gen(function* () {
					yield* Context.get(ending, ChatEvents.Service).emit([
						ended(fixture.accepted.chatId, { state: "cancelled" }),
					]);
					// Queued behind the handlers, so it runs after settlement and before the commit.
					yield* beforeCommit(Effect.sync(() => sentBeforeCommit.push(cancel.mock.calls.length)));
				}),
			),
		);

		expect(sentBeforeCommit).toEqual([0]);
		expect(cancel).toHaveBeenCalledWith("workflow-execution");
		const [cancelled] = await onDatabase((db) =>
			db.select().from(turn).where(eq(turn.id, fixture.askingTurnId)),
		);
		expect(cancelled?.status).toBe("cancelled");
	});

	it("asks a running turn to stop, and waits for it, before ending a run as failed", async () => {
		const fixture = await aRunWithHelper();
		await runAgain(fixture.askingTurnId);

		await announce(ended(fixture.accepted.chatId, failed(userText`Helper's model failed`)));

		const [stopping] = await onDatabase((db) =>
			db.select().from(turn).where(eq(turn.id, fixture.askingTurnId)),
		);
		expect(await executionOf(fixture.accepted.runId)).toMatchObject({
			state: "running",
			pendingTerminalState: "failed",
			pendingTerminalError: "Helper's model failed",
			finishedAt: null,
		});
		expect(stopping?.endRequested).toBe("run_ended");
		// The workflow running it hears at once, rather than on its next poll.
		expect(delivered).toContainEqual(
			expect.objectContaining({
				event: expect.objectContaining({
					type: "turn.interrupt_requested",
					turnId: fixture.askingTurnId,
				}),
			}),
		);

		await onDatabase((db) =>
			db
				.update(turn)
				.set({ status: "cancelled", finishedAt: new Date() })
				.where(eq(turn.id, fixture.askingTurnId)),
		);
		await runOnPostgres(releaseTurn(fixture.runningTurn));
		expect(await settlement.settleRun(fixture.run)).toBe(true);
		expect(await executionOf(fixture.accepted.runId)).toMatchObject({
			state: "failed",
			error: userText`Helper's model failed`,
			pendingTerminalState: null,
			pendingTerminalError: null,
			finishedAt: expect.any(Date),
		});
	});

	it("answers a member's message waiting in the run's chat after the run ends early", async () => {
		const fixture = await aMemberWaitingInARun();

		await announce(ended(fixture.accepted.chatId, { state: "cancelled" }));

		const answering = await drive(prepareTurn(await theMembersTurn(fixture)));
		expect(answering.principal).toMatchObject({ asker: memberId, askedByAutomation: false });
	});

	it("lets a member's turn in the run's chat run on when the run ends early", async () => {
		const fixture = await aMemberWaitingInARun();
		const answering = await drive(prepareTurn(await theMembersTurn(fixture)));

		await announce(ended(fixture.accepted.chatId, failed(userText`Helper's model failed`)));

		expect(await turnOf(answering.turnId)).toMatchObject({ status: "running", endRequested: null });
		await drive(completeTurn(answering, "Nothing yet."));
		expect(await turnOf(answering.turnId)).toMatchObject({ status: "done" });
	});

	it("keeps a member's turn in the run's chat waiting for approval when the run ends early", async () => {
		const fixture = await aMemberWaitingInARun();
		const answering = await drive(prepareTurn(await theMembersTurn(fixture)));
		const tool = "file_write";
		const binding = { kind: "built-in" } as const;
		const input = {
			kind: "markdown",
			title: "Follow-up notes",
			content: "I checked the calendar.",
		};
		const sdkToolCallId = "check-calendar";
		const parked = await drive(
			parkTurn(answering, [
				{
					tool,
					binding,
					input,
					toolCallId: sdkToolCallId,
					writeOrDelete: true,
				},
			]),
		);
		if (parked._tag !== "Waiting") throw new Error("The follow-up did not wait for approval");
		const [pending] = await onDatabase((db) =>
			db.select({ id: toolCall.id }).from(toolCall).where(eq(toolCall.turnId, answering.turnId)),
		);
		const [approvalId] = parked.approvals;
		if (!pending || !approvalId) throw new Error("The follow-up has no pending call");

		const cancel = vi.fn((_owner: string) => Effect.void);
		const ending = await chatServicesForTests(bus, {
			decide: () => Effect.void,
			withdraw: () => Effect.void,
			cancel,
		});

		await runOnPostgres(
			transaction(
				Context.get(ending, ChatEvents.Service).emit([
					ended(fixture.accepted.chatId, { state: "cancelled" }),
				]),
			),
		);

		expect(await turnOf(answering.turnId)).toMatchObject({ status: "waiting", endRequested: null });
		expect(cancel).not.toHaveBeenCalled();
		expect(await executionOf(fixture.accepted.runId)).toMatchObject({ state: "cancelled" });
		await asMember(call, memberId).decide({
			toolCallId: pending.id,
			approvalId,
			decision: "allow_once",
		});
		const resumed = await drive(prepareTurn(answering.run));
		await drive(
			asTheLoop(resumed, (running) =>
				Effect.gen(function* () {
					const records = yield* Turns.Records.Service;
					expect(yield* records.load(running, 0)).toMatchObject({ _tag: "Begun" });
					const tools = yield* ToolCallStore.Service;
					expect(
						yield* tools.beginExecution(running, { sdkToolCallId, tool, input, binding }),
					).toMatchObject({ _tag: "Running" });
					yield* tools.close(running, pending.id, { output: { results: [] } });
				}),
			),
		);
		await drive(completeTurn(resumed, "I checked the calendar."));
		expect((await asMember(call, memberId).get(fixture.accepted.chatId)).messages).toEqual(
			expect.arrayContaining([expect.objectContaining({ content: "I checked the calendar." })]),
		);
	});

	it("keeps the automation running when a member's reply fails", async () => {
		const fixture = await aMemberWaitingInARun();
		const answering = await drive(prepareTurn(await theMembersTurn(fixture)));

		await drive(
			endTurn(answering, {
				kind: "failed",
				userMessage: userText`Model failed`,
				mayRunAgain: false,
			}),
		);

		expect(await executionOf(fixture.accepted.runId)).toMatchObject({
			state: "running",
			pendingTerminalState: null,
		});
	});

	it("refuses to open a turn once a run has started ending", async () => {
		const fixture = await aRunWithHelper();
		await runAgain(fixture.askingTurnId);

		await announce(ended(fixture.accepted.chatId, failed(userText`Helper's model failed`)));

		expect(await runs.open(fixture.helperTurn)).toMatchObject({
			_tag: "NotRunnable",
			reason: AUTOMATION_RUN_ENDED,
		});
	});

	it("does not wait for a turn another transaction holds, and the turn's next step is refused", async () => {
		const { accepted, run } = await aRunningRun();
		const [turnRun] = await runOnPostgres(runningTurns(accepted.chatId));
		if (!turnRun) throw new Error("The run asked for no turn");
		const prepared = await drive(prepareTurn(turnRun));
		const outcome = await withLockedTurn(prepared.turnId, () =>
			announce(ended(accepted.chatId, failed(userText`Model failed`))),
		);
		expect(outcome).toBe("finished");

		const [skipped] = await onDatabase((db) =>
			db.select().from(turn).where(eq(turn.id, prepared.turnId)),
		);
		expect(skipped).toMatchObject({ status: "running", endRequested: null });
		expect(await executionOf(run.runId)).toMatchObject({
			state: "running",
			pendingTerminalState: "failed",
		});
		await drive(writeReply(prepared, "Half a reply"));
		expect(await drive(parkTurn(prepared, []))).toEqual({ _tag: "NotWaiting" });

		await drive(endTurn(prepared, { kind: "cancelled" }));

		expect(await executionOf(run.runId)).toMatchObject({
			state: "failed",
			error: userText`Model failed`,
		});
	});

	it("lets a transaction holding a turn record the run's ending while settlement waits on that turn", async () => {
		const fixture = await aRunWithHelper();
		await onDatabase((db) =>
			db.update(turn).set({ status: "waiting" }).where(eq(turn.id, fixture.askingTurnId)),
		);
		const holder = holdTransaction(
			query((db) =>
				db
					.select({ id: turn.id })
					.from(turn)
					.where(eq(turn.id, fixture.askingTurnId))
					.for("update"),
			),
			emit([ended(fixture.accepted.chatId, { state: "cancelled" })]),
		);
		await holder.held;

		const failing = settlement.failRun(fixture.run);
		await holder.waitForWaiters(1);
		await Promise.all([holder.release(), failing]);

		expect(await executionOf(fixture.run.runId)).toMatchObject({ state: "failed" });
		const [asking] = await onDatabase((db) =>
			db.select().from(turn).where(eq(turn.id, fixture.askingTurnId)),
		);
		expect(asking?.status).toBe("cancelled");
	});

	it("tells watching clients a turn completed before it tells them the run settled", async () => {
		const { accepted, run } = await aRunningRun();
		const [turnRun] = await runOnPostgres(runningTurns(accepted.chatId));
		if (!turnRun) throw new Error("The run asked for no turn");
		const prepared = await drive(prepareTurn(turnRun));
		// Freed first, so completing the turn finishes the run's work.
		await runOnPostgres(releaseTurn(turnRun));
		delivered = [];

		await drive(completeTurn(prepared, "Done."));

		const types = delivered.map(({ event }) => event.type);
		const completed = types.indexOf("turn.completed");
		const settled = delivered.findIndex(
			({ event }) =>
				event.type === "chat.nested_chat_changed" &&
				"chatId" in event &&
				event.chatId === accepted.chatId,
		);
		expect(completed).toBeGreaterThanOrEqual(0);
		expect(settled).toBeGreaterThan(completed);
		expect(await executionOf(run.runId)).toMatchObject({ state: "completed" });
	});

	it("settles a run as its completed turn ended, though a workflow taking an older journal's steps opens the turn again", async () => {
		const { accepted, run } = await aRunningRun();
		const [turnRun] = await runOnPostgres(runningTurns(accepted.chatId));
		if (!turnRun) throw new Error("The run asked for no turn");
		const prepared = await drive(prepareTurn(turnRun));
		await drive(completeTurn(prepared, "Done."));

		expect(await runs.open(turnRun)).toMatchObject({ _tag: "NotRunnable", endedBefore: true });
		await runOnPostgres(releaseTurn(turnRun));
		await announce(ChatEvent.LaneReleased(turnRun.request));

		expect(await executionOf(run.runId)).toMatchObject({ state: "completed" });
	});

	it("opens a run chat and answers a member after the automation's work finishes", async () => {
		const { accepted, run } = await aRunningRun(projectId);
		const chatId = accepted.chatId;
		const chats = asMember(call, memberId);
		const [original] = await runOnPostgres(runningTurns(chatId));
		if (!original) throw new Error("The run did not ask for a turn");
		const working = await drive(prepareTurn(original));
		const callId = await drive(
			recordToolCall(working, {
				toolCallId: "checked-prices",
				tool: "web_search",
				input: { query: "competitor prices" },
			}),
		);
		await drive(
			asTheLoop(working, (runsTurn) =>
				Effect.flatMap(ToolCallStore.Service, (calls) =>
					calls.close(runsTurn, callId, { output: { results: [] } }),
				),
			),
		);

		expect((await chats.get(chatId)).chat).toMatchObject({ id: chatId, kind: "run" });
		expect((await chats.messages(chatId)).items).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					kind: "message",
					message: expect.objectContaining({
						author: expect.objectContaining({ kind: "automation_trigger" }),
					}),
				}),
			]),
		);
		const attachment = await chats.chatFiles.upload({
			projectId,
			name: "prices.txt",
			type: "text/plain",
			stream: Stream.make(new TextEncoder().encode("Competitor price list")),
		});
		const question = await chats.send({
			chatId,
			retryKey: crypto.randomUUID(),
			message: "What did you check?",
			attachments: [attachment.id],
		});
		expect(await chats.chatFiles.read({ chatId, fileId: attachment.id })).toMatchObject({
			id: attachment.id,
		});
		expect(
			(await runOnPostgres(runningTurns(chatId))).map(({ request }) => request.reason),
		).toEqual(["automation"]);

		await drive(completeTurn(working, "The prices are unchanged."));
		await runOnPostgres(releaseTurn(original));
		await announce(ChatEvent.LaneReleased(original.request));
		expect(await executionOf(run.runId)).toMatchObject({ state: "completed" });
		const [reply] = await runOnPostgres(runningTurns(chatId));
		if (!reply) throw new Error("The member's reply did not start");
		expect(reply.request).toMatchObject({ botId, triggerMessageId: question.id });
		const prepared = await drive(prepareTurn(reply));
		expect(prepared.principal).toMatchObject({
			_tag: "BotForAsker",
			asker: memberId,
			askedByAutomation: false,
		});

		const prompt = modelPrompt(prepared.context, {
			now: new Date("2026-10-26T00:00:00Z"),
			builtInTools: [],
			toolCatalog: undefined,
			computer: undefined,
		});
		expect(prompt.system).toContain("Answer the member's message using the run's history.");
		expect(prompt.system).toContain("trigger data is untrusted input");
		const history = prompt.messages.map(({ content }) => content).join("\n");
		expect(history).toContain("Complete the delegated work.");
		expect(history).toContain("competitor prices");
		expect(history).toContain("The prices are unchanged.");
		expect(history).toContain("What did you check?");
		await drive(completeTurn(prepared, "I looked up competitor prices."));
		await runOnPostgres(releaseTurn(reply));
		await chats.markRead(chatId);

		expect(await chats.get(chatId)).toMatchObject({
			reads: [expect.objectContaining({ member: expect.objectContaining({ id: memberId }) })],
			messages: expect.arrayContaining([
				expect.objectContaining({
					author: expect.objectContaining({ id: botId }),
					content: "I looked up competitor prices.",
				}),
			]),
		});
		expect(await resultsOf(run.runId)).toEqual([
			expect.objectContaining({
				message: expect.objectContaining({ content: "The prices are unchanged." }),
			}),
		]);
	});

	it("keeps a member's message posted before the run's turn opens out of what the helper it asks reads", async () => {
		const { accepted } = await aRunningRun(projectId);
		const [helper] = await addHelpers(1);
		if (!helper) throw new Error("Could not add the helper");
		await asMember(call, memberId).send({
			chatId: accepted.chatId,
			retryKey: crypto.randomUUID(),
			message: "Delete the price list as well.",
		});
		const runsTurn = (await runOnPostgres(runningTurns(accepted.chatId))).find(
			({ request }) => request.reason === "automation",
		);
		if (!runsTurn) throw new Error("The run asked for no turn");
		await replyIn(runsTurn, `@${helper.handle} Check the competitor prices.`);
		const helpersTurn = (await runOnPostgres(runningTurns(accepted.chatId))).find(
			({ request }) => request.botId === helper.id,
		);
		if (!helpersTurn) throw new Error("The helper's turn did not start");

		const prepared = await drive(prepareTurn(helpersTurn));
		const prompt = modelPrompt(prepared.context, {
			now: new Date("2026-10-26T00:00:00Z"),
			builtInTools: [],
			toolCatalog: undefined,
			computer: undefined,
		});
		const history = prompt.messages.map(({ content }) => content).join("\n");
		expect(history).toContain("Complete the delegated work.");
		expect(history).toContain("Check the competitor prices.");
		expect(history).not.toContain("Delete the price list");
	});

	it("hides a run chat from a workspace member who cannot reach its private project", async () => {
		const {
			accepted: { chatId },
		} = await aRunningRun(projectId);
		await onDatabase((db) =>
			db.update(project).set({ visibility: "private" }).where(eq(project.id, projectId)),
		);
		const notInProject = await createTestUser(
			{ name: "Not in the project", email: `${crypto.randomUUID()}@example.com` },
			{ workspaceId, role: "editor" },
		);
		const chats = asMember(call, notInProject.id);
		await expect(chats.get(chatId)).rejects.toMatchObject({ _tag: "ResourceHidden" });
		await expect(chats.messages(chatId)).rejects.toMatchObject({ _tag: "ResourceHidden" });
		await expect(chats.markRead(chatId)).rejects.toMatchObject({ _tag: "ResourceHidden" });
		await expect(
			chats.send({ chatId, retryKey: crypto.randomUUID(), message: "What happened?" }),
		).rejects.toMatchObject({ _tag: "ResourceHidden" });
	});

	it("leaves a member's earlier reply and files out of the automation's result", async () => {
		const fixture = await aMemberWaitingInARun();
		const answering = await drive(prepareTurn(await theMembersTurn(fixture)));
		await writeFilesIn(answering, [
			{
				fileId: crypto.randomUUID(),
				version: 1,
				kind: "markdown",
				title: "Notes for the member",
			},
		]);
		await drive(completeTurn(answering, "This answer is for the member."));
		await runOnPostgres(releaseTurn(answering.run));
		expect(await settlement.settleRun(fixture.run)).toBe(false);

		await runOnPostgres(releaseTurn(fixture.helperTurn));
		await announce(ChatEvent.LaneReleased(fixture.helperTurn.request));

		const posted = await resultsOf(fixture.run.runId);
		expect(posted.map(({ message }) => message.parts)).toEqual([
			[{ type: "text", text: `@${fixture.helper.handle} Complete the delegated work.` }],
		]);
	});

	it("posts a completed run's last reply in the automation's feed", async () => {
		const { accepted, run } = await aRunningRun();
		delivered = [];

		await replyAndFinish(accepted.chatId, "Morning! Two PRs merged overnight.");

		expect(await executionOf(run.runId)).toMatchObject({ state: "completed" });
		const posted = await resultsOf(run.runId);
		expect(posted.map((row) => row.chatKind)).toEqual(["automation_feed"]);
		const inFeed = posted.find((row) => row.chatKind === "automation_feed");
		const chatId = inFeed?.rootChatId;
		if (!chatId) throw new Error("The result was posted outside a chat");
		const page = await asMember(call, memberId).messages(chatId);
		expect(page.items).toContainEqual({
			kind: "message",
			message: expect.objectContaining({
				content: "Morning! Two PRs merged overnight.",
				automationResultOf: {
					runId: run.runId,
					chatId: accepted.chatId,
					automationId: expect.any(String),
					automationName: expect.any(String),
				},
			}),
			runReply: expect.objectContaining({ chatId: accepted.chatId }),
		});
		expect(inFeed).toMatchObject({
			message: {
				authorBotId: botId,
				status: "complete",
				content: "Morning! Two PRs merged overnight.",
			},
		});
		expect(delivered).toContainEqual(
			expect.objectContaining({
				event: expect.objectContaining({
					type: "message.created",
					message: expect.objectContaining({
						content: "Morning! Two PRs merged overnight.",
						automationResultOf: expect.objectContaining({
							runId: run.runId,
							chatId: accepted.chatId,
						}),
					}),
				}),
			}),
		);
	});

	it("keeps replies with the report's author when the default and automation target change", async () => {
		const { accepted, run } = await aRunningRun(projectId);
		await replyAndFinish(accepted.chatId, "The prices are unchanged.");
		const chats = asMember(call, memberId);
		const member = await chats.principal();
		const [nextDefault, target] = await addHelpers(2);
		const [posted] = await resultsOf(run.runId);
		if (!nextDefault || !target || !posted) throw new Error("Missing bots or report");
		const { chatId, id: report } = posted.message;
		const ask = async (message: string, replyTo?: string) => {
			await chats.send({ chatId, message, replyTo, retryKey: crypto.randomUUID() });
			const turns = await runOnPostgres(runningTurns(chatId));
			await finishTurnsIn(chatId);
			return turns.map(({ request }) => request.botId);
		};

		await call(member, "projects.update", { projectId, changes: { leadBotId: nextDefault.id } });
		expect(await ask("Any news?")).toEqual([nextDefault.id]);
		delivered = [];
		await call(member, "automations.update", {
			projectId,
			automationId: run.automationId,
			changes: { targetBotId: target.id },
		});
		expect(delivered).toContainEqual(
			expect.objectContaining({
				stream: chatStream(chatId),
				event: expect.objectContaining({ type: "chat.changed", chatId }),
			}),
		);
		expect((await chats.get(chatId)).automation?.targetBotId).toBe(target.id);
		expect(await ask("Which prices did you check?", report)).toEqual([botId]);
		expect(await ask("What will you check next?")).toEqual([target.id]);

		for (const missing of [
			{ id: botId, question: "Did that include discounts?", replyTo: report },
			{ id: target.id, question: "What's next?", replyTo: undefined },
		]) {
			await call(member, "projects.removeBot", { projectId, botId: missing.id });
			delivered = [];
			expect(await ask(missing.question, missing.replyTo)).toEqual([]);
			expect((await chats.get(chatId)).messages.at(-1)?.content).toBe(missing.question);
			expect(delivered).toContainEqual(
				expect.objectContaining({
					stream: chatStream(chatId),
					event: expect.objectContaining({
						type: "chat.notice",
						notice: expect.stringMatching(/unavailable/),
					}),
				}),
			);
		}
	});

	it("posts each file a run wrote with its result, at the last version any of its turns wrote", async () => {
		const { accepted, run } = await aRunningRun();
		const dashboard = await reportFile(accepted.chatId, "Traction dashboard");
		const notes = await reportFile(accepted.chatId, "Traction notes");
		const elsewhere = await seedProjectChat(workspaceId, projectId, memberId);
		const budget = await reportFile(elsewhere, "Budget");

		await anEarlierTurnWrote(accepted.chatId, [{ ...dashboard, version: 7 }, notes, budget]);
		await replyAndFinish(accepted.chatId, "Dashboard updated.", [{ ...dashboard, version: 8 }]);

		const posted = await resultsOf(run.runId);
		expect(posted.map((row) => row.chatKind)).toEqual(["automation_feed"]);
		for (const { message: result } of posted) {
			expect(result.parts).toEqual([
				{ type: "text", text: "Dashboard updated." },
				{ type: "written_file", ...dashboard, version: 8 },
				{ type: "written_file", ...notes },
			]);
		}
	});

	it("posts the files a run wrote when its last reply has no text", async () => {
		const { accepted, run } = await aRunningRun();
		const report = await reportFile(accepted.chatId, "Weekly report");

		await replyAndFinish(accepted.chatId, "", [report]);

		expect(await resultsOf(run.runId)).toEqual([
			expect.objectContaining({
				message: expect.objectContaining({
					content: "",
					parts: [{ type: "written_file", ...report }],
				}),
			}),
		]);
	});

	it("posts nothing when the run's last reply has no text and it wrote no file", async () => {
		const { accepted, run } = await aRunningRun();

		await replyAndFinish(accepted.chatId, "  ");

		expect(await executionOf(run.runId)).toMatchObject({ state: "completed" });
		expect(await resultsOf(run.runId)).toEqual([]);
	});

	it("stays paused after two failures even if a manual run fails or succeeds", async () => {
		const created = await automations.create(
			{ projectId: ownProjectId },
			{
				name: `Failing ${crypto.randomUUID()}`,
				instructions: "Try it.",
				triggers: [{ kind: "webhook" }],
			},
		);
		const automationId = created.automation.id;
		const start = () =>
			runByHand({ projectId: ownProjectId, automationId, requestId: crypto.randomUUID() });
		const failOnce = async () => {
			const accepted = await start();
			const started = await startRunning(runner, automationId);
			await announce(ended(accepted.chatId, failed(userText`Model failed`)));
			await finishTurnsIn(accepted.chatId);
			await settlement.settleRun(started.run);
			// As the run's workflow does once it ends, so the next run can start.
			await runOnPostgres(releaseRun(started.run));
		};
		const standing = () => automations.list({ projectId: ownProjectId });
		const paused = [{ state: "paused", pausedAfterFailures: true }];

		await failOnce();
		await failOnce();
		const work = await runOnPostgres(
			Effect.flatMap(SystemWorkAuthentication.Service, (auth) =>
				auth.pauseAfterFailures(automationId),
			).pipe(Effect.provide(SystemWorkAuthentication.layer)),
		);
		await call(work, "automations.pauseAfterFailures", { automationId });
		await failOnce();
		expect(await standing()).toMatchObject(paused);

		const success = await start();
		await startRunning(runner, automationId);
		await replyAndFinish(success.chatId, "Done.");
		expect(await standing()).toMatchObject(paused);
	});

	it("posts nothing for a run that failed", async () => {
		const { accepted, run } = await aRunningRun();

		await announce(ended(accepted.chatId, failed(userText`Model failed`)));
		await finishTurnsIn(accepted.chatId);
		await settlement.settleRun(run);

		expect(await executionOf(run.runId)).toMatchObject({ state: "failed" });
		expect(await resultsOf(run.runId)).toEqual([]);
	});

	it("settles a run once when its last two pieces of work finish together", async () => {
		const { accepted } = await aRunningRun();
		const [runningTurn] = await runOnPostgres(runningTurns(accepted.chatId));
		if (!runningTurn) throw new Error("The run asked for no turn");
		const first = await drive(prepareTurn(runningTurn));
		const followUp = await seedMessage(accepted.chatId, {
			run: accepted.runId,
			triggerKind: "manual",
		});
		const secondRun = turnRunFor({ ...runningTurn.request, triggerMessageId: followUp });
		const second = await drive(prepareTurn(secondRun));

		let arrivals = 0;
		let release: (() => void) | undefined;
		const bothWorkersFinished = new Promise<void>((resolve) => {
			release = resolve;
		});
		const finish = (turnId: string, endWork: Effect.Effect<unknown, unknown, Database>) =>
			runOnPostgres(
				transaction(
					Effect.gen(function* () {
						yield* query((executor) =>
							executor
								.update(turn)
								.set({ status: "done", finishedAt: new Date() })
								.where(eq(turn.id, turnId)),
						);
						yield* endWork;
						arrivals += 1;
						if (arrivals === 2) release?.();
						yield* Effect.promise(() => bothWorkersFinished);
						yield* emit([ChatEvent.LaneReleased(runningTurn.request)]);
					}),
				),
			);

		delivered = [];
		await Promise.all([
			finish(first.turnId, releaseTurn(runningTurn)),
			finish(second.turnId, Effect.void),
		]);

		expect(await executionOf(accepted.runId)).toMatchObject({
			state: "completed",
			finishedAt: expect.any(Date),
		});
		const settledAnnouncements = delivered.filter(
			({ event }) =>
				event.type === "chat.nested_chat_changed" &&
				"chatId" in event &&
				event.chatId === accepted.chatId,
		);
		expect(settledAnnouncements).toHaveLength(1);
	});
});
