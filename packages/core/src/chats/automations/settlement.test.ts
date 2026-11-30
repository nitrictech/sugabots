import type { WrittenFilePart } from "@sugabots/contracts";
import { type UserText, userText } from "@sugabots/errors";
import { eq } from "drizzle-orm";
import { Cause, Context, Effect, Layer, Logger } from "effect";
import { WorkflowEngine } from "effect/unstable/workflow";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { seedMessage } from "../../authentication/seed.test-support.ts";
import { SystemWorkAuthentication } from "../../authentication/system-work.ts";
import { askerColumns } from "../../authentication/turn-facts.ts";
import { beforeCommit, type Database, query, transaction } from "../../database/database.ts";
import type { CommittedEvent } from "../../database/events/outbox.ts";
import {
	automation,
	automationRun,
	bot,
	laneRequest,
	message,
	placedChat,
	project,
	projectBot,
	turn,
	workspace,
} from "../../database/schema.ts";
import {
	closeDatabase,
	holdTransaction,
	onDatabase,
	onPostgres,
	runOnPostgres,
	waitUntilWaitingOnLocks,
} from "../../database/testing.ts";
import { asMember } from "../../operations/chats/testing.ts";
import { servedOperations } from "../../operations/testing.ts";
import { authenticators, principals } from "../../proofs/world.test-support.ts";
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
import type { Turns } from "../turns/turns.ts";
import { Automation, automationWorkflow } from "./automation.workflow.ts";
import { AutomationRunner } from "./automation-runner.ts";
import { AutomationSettlement } from "./settlement.ts";
import { automationStepsLayer } from "./steps.ts";
import { AutomationStore } from "./store.ts";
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
	const store = await drive(Effect.provide(AutomationStore.Service, AutomationStore.layer));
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

	/**
	 * A running run of a project's automation whose bot asked `count` other
	 * bots of the project for help: its asking turn is done, with the reply
	 * that mentioned them, and each helper's turn on that reply is asked for in
	 * the run's chat, holding its lane, as the run's own turn workflow still
	 * holds its.
	 */
	async function aRunWithHelpers(count: number) {
		const { accepted, run } = await aRunningRun(projectId);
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
		const followUp = await seedMessage(chatId, { member: memberId });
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

	const recordArchive = () =>
		Effect.gen(function* () {
			yield* query((db) =>
				db
					.select({ id: workspace.id })
					.from(workspace)
					.where(eq(workspace.id, workspaceId))
					.for("no key update"),
			);
			yield* query((db) =>
				db.update(project).set({ archivedAt: new Date() }).where(eq(project.id, projectId)),
			);
		});

	it("archives without a deadlock when settlement is about to record a second consecutive failure", async () => {
		const first = await aRunningRun(projectId);
		await settlement.failRun(first.run);
		await runOnPostgres(releaseRun(first.run));
		const { automationId } = first.run;
		const accepted = await runByHand({ projectId, automationId, requestId: crypto.randomUUID() });
		const second = await startRunning(runner, automationId);
		const archiving = holdTransaction(
			recordArchive().pipe(Effect.andThen(store.pauseProject(workspaceId, projectId))),
			store.cancelProjectRuns(workspaceId, projectId),
		);
		await archiving.held;

		const failing = settlement.failRun(second.run);
		await archiving.waitForWaiters(1);
		await archiving.release();
		await failing;

		expect(await executionOf(first.run.runId)).toMatchObject({ state: "failed" });
		expect(await executionOf(accepted.runId)).toMatchObject({ state: "cancelled" });
	});

	it("settles a completed reply as cancelled when archive commits first", async () => {
		const { accepted, run } = await aRunningRun(projectId);
		const [turnRun] = await runOnPostgres(runningTurns(accepted.chatId));
		if (!turnRun) throw new Error("The run asked for no turn");
		await replyIn(turnRun, "This reply stays in the run's chat.");
		await runOnPostgres(releaseTurn(turnRun));
		const archiving = holdTransaction(
			recordArchive().pipe(Effect.andThen(store.cancelProjectRuns(workspaceId, projectId))),
		);
		await archiving.held;

		const settling = settlement.settleRun(run);
		await archiving.waitForWaiters(1);
		await archiving.release();

		expect(await settling).toBe(true);
		expect(await executionOf(run.runId)).toMatchObject({ state: "cancelled" });
		expect(await resultsOf(run.runId)).toEqual([]);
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
		await runOnPostgres(
			Automation.execute({ automationId: automation.id, runId }).pipe(Effect.provide(workflow)),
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
		const holder = holdTransaction(
			query((db) =>
				db.select({ id: turn.id }).from(turn).where(eq(turn.id, prepared.turnId)).for("update"),
			),
		);
		await holder.held;

		const settlementFinished = announce(ended(accepted.chatId, failed(userText`Model failed`)));
		const lockObservation = new AbortController();
		const outcome = await Promise.race([
			settlementFinished.then(() => "finished"),
			waitUntilWaitingOnLocks(1, lockObservation.signal).then(() => "waiting on the turn lock"),
		]).finally(async () => {
			lockObservation.abort();
			await holder.release();
		});
		await settlementFinished;
		expect(outcome, "Settlement must finish while the running turn is still locked").toBe(
			"finished",
		);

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
		await waitUntilWaitingOnLocks(1);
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

	it("posts each file a run wrote with its result, at the last version any of its turns wrote", async () => {
		const { accepted, run } = await aRunningRun();
		const dashboard = {
			fileId: crypto.randomUUID(),
			kind: "html" as const,
			title: "Traction dashboard",
		};
		const notes = {
			fileId: crypto.randomUUID(),
			kind: "markdown" as const,
			title: "Traction notes",
			version: 1,
		};

		await anEarlierTurnWrote(accepted.chatId, [{ ...dashboard, version: 7 }, notes]);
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
		const report = {
			fileId: crypto.randomUUID(),
			kind: "markdown" as const,
			title: "Weekly report",
			version: 2,
		};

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

	it.each([
		{ archive: false, stateAfterManualRun: "enabled" },
		{ archive: true, stateAfterManualRun: "paused" },
	] as const)(
		"leaves a failure-paused automation $stateAfterManualRun after a manual run (archive: $archive)",
		async ({ archive, stateAfterManualRun }) => {
			const created = await automations.create(
				{ projectId },
				{
					name: `Failing ${crypto.randomUUID()}`,
					instructions: "Try it.",
					triggers: [
						{
							kind: "routine",
							schedule: { repeat: "cron", expression: "0 9 * * *" },
							timezone: "UTC",
						},
					],
				},
			);
			const automationId = created.automation.id;
			const failOnce = async () => {
				const accepted = await runByHand({
					projectId,
					automationId,
					requestId: crypto.randomUUID(),
				});
				const started = await startRunning(runner, automationId);
				await announce(ended(accepted.chatId, failed(userText`Model failed`)));
				await finishTurnsIn(accepted.chatId);
				await settlement.settleRun(started.run);
				// As the run's workflow does once it ends, so the next run can start.
				await runOnPostgres(releaseRun(started.run));
			};
			const standing = async () => {
				const [row] = await onDatabase((db) =>
					db
						.select({
							state: automation.state,
							pausedAfterFailuresAt: automation.pausedAfterFailuresAt,
							pausePending: automation.pauseAfterFailuresPendingAt,
						})
						.from(automation)
						.where(eq(automation.id, automationId)),
				);
				return row;
			};

			await failOnce();
			expect(await standing()).toEqual({
				state: "enabled",
				pausedAfterFailuresAt: null,
				pausePending: null,
			});
			await failOnce();
			expect(await standing()).toEqual({
				state: "enabled",
				pausedAfterFailuresAt: null,
				pausePending: expect.any(Date),
			});
			const work = await runOnPostgres(
				Effect.flatMap(SystemWorkAuthentication.Service, (auth) =>
					auth.pauseAfterFailures(automationId),
				).pipe(Effect.provide(SystemWorkAuthentication.layer)),
			);
			await call(work, "automations.pauseAfterFailures", { automationId });
			expect(await standing()).toEqual({
				state: "paused",
				pausedAfterFailuresAt: expect.any(Date),
				pausePending: null,
			});

			if (archive) {
				const admin = await principals(await authenticators()).member(memberId);
				await call(admin, "projects.archive", { projectId });
				await call(admin, "projects.unarchive", { projectId });
			}

			await runByHand({
				projectId,
				automationId,
				requestId: crypto.randomUUID(),
			});
			expect(await standing()).toEqual({
				state: stateAfterManualRun,
				pausedAfterFailuresAt: null,
				pausePending: null,
			});
			const admin = await principals(await authenticators()).member(memberId);
			expect(await call(admin, "automations.list", { projectId })).toEqual([
				expect.objectContaining({
					id: automationId,
					triggers: [
						expect.objectContaining({
							kind: "routine",
							nextScheduledAt: archive ? null : expect.any(String),
						}),
					],
				}),
			]);
		},
	);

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
		const followUp = await seedMessage(accepted.chatId, { member: memberId });
		const secondRun = await runOnPostgres(
			turnRunFor({ ...runningTurn.request, triggerMessageId: followUp }),
		);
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
