import { randomUUID } from "node:crypto";
import { chatStream, type QuestionRequest } from "@sugabots/contracts";
import { seedConnectorQuestion, seedMember } from "@sugabots/core/authentication/seed.test-support";
import { AutomationRunner } from "@sugabots/core/chats/automations/automation-runner";
import { startRunning } from "@sugabots/core/chats/automations/testing";
import { ConnectorCatalog } from "@sugabots/core/chats/tools/connector-catalog";
import { CALL_TOOL } from "@sugabots/core/chats/tools/tool-search/tool";
import { aChatWithConnectorAwaitingReply } from "@sugabots/core/chats/turns/testing";
import { EventBus } from "@sugabots/core/database/events/bus";
import type { CommittedEvent } from "@sugabots/core/database/events/outbox";
import { connector, connectorQuestion, toolCall } from "@sugabots/core/database/schema";
import {
	closeDatabase,
	onDatabase,
	onPostgres,
	runOnPostgres,
} from "@sugabots/core/database/testing";
import { asMember } from "@sugabots/core/operations/chats/testing";
import { ConnectorStore } from "@sugabots/core/providers/connectors/connector-store";
import { jsonSchema } from "ai";
import { eq } from "drizzle-orm";
import { Context, Duration, Effect } from "effect";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { botLoopOnPostgres, calling, controlledClock, toolResultFor } from "./testing.ts";

/**
 * A connector's questions through the bot loop on Postgres: its server asks
 * partway through a call, the turn's asker answers through the API, and the
 * server's call goes on with what they said.
 */
/** A session with a connector's server, as the catalog opens one. */
type ServerSession = Awaited<ReturnType<NonNullable<ConnectorCatalog.Parts["connect"]>>>;

describe.skipIf(!process.env.DATABASE_URL)(
	"a connector's questions, against Postgres",
	async () => {
		const delivered: CommittedEvent[] = [];
		let events: EventBus.Interface;
		const loop = await botLoopOnPostgres(delivered, (committed) =>
			events.publishCommitted([...committed]),
		);
		const chatsAs = (memberId: string) => asMember(loop.call, memberId);
		let chatId: string;
		let connectorId: string;
		let workspaceId: string;
		let askerId: string;
		let botId: string;

		afterAll(async () => {
			await closeDatabase();
		});

		beforeEach(async () => {
			delivered.length = 0;
			events = EventBus.inProcess();
			({
				chatId,
				connectorId,
				workspaceId,
				botId,
				adminId: askerId,
			} = await aChatWithConnectorAwaitingReply(chatsAs));
			await onDatabase((db) =>
				db
					.update(connector)
					.set({ handle: "wiki", toolAccess: { find: "allow" } })
					.where(eq(connector.id, connectorId)),
			);
		});

		const spaceForm: QuestionRequest = {
			mode: "form",
			form: {
				fields: [{ name: "space", required: true, field: { kind: "text", label: "Space" } }],
			},
		};

		/**
		 * A connector whose one tool, `find`, asks its question partway through
		 * each call and returns what it was told. `opened` records what each
		 * session was opened to take.
		 */
		const askingConnector = async (request: QuestionRequest = spaceForm) => {
			const told: unknown[] = [];
			// Aborted when the case says the server stopped waiting and the call ended.
			const callEnded = new AbortController();
			const definition = { name: "find", inputSchema: { type: "object" as const } };
			const session: ServerSession = {
				list: async () => ({
					definitions: { tools: [definition] },
					instructions: undefined,
					tools: [
						{
							described: { name: "find", description: null, readOnly: true, destructive: false },
							inputSchema: definition.inputSchema,
							tool: { inputSchema: jsonSchema(definition.inputSchema) },
						},
					],
				}),
				run: async (_listing, _name, _input, _options, ask) => {
					const answer = ask
						? await ask({ message: "Which space?", request }, callEnded.signal)
						: "nobody to ask";
					told.push(answer);
					return { content: [{ type: "text", text: JSON.stringify(answer) }] };
				},
				close: async () => {},
			};
			const store = await runOnPostgres(
				ConnectorStore.Service.pipe(Effect.provide(ConnectorStore.layer)),
			);
			const connect = vi.fn(async () => session);
			const connectorTools = ConnectorCatalog.from({
				connectors: store,
				httpClients: { for: () => fetch },
				connect,
			});
			return { connectorTools, connect, told, endCall: () => callEnded.abort() };
		};

		/** The question the chat's tool call waits on, once its server has asked it. */
		const askedQuestion = async () => {
			for (let tries = 0; tries < 200; tries++) {
				const [asked] = await onDatabase((db) =>
					db
						.select({ id: connectorQuestion.id, toolCallId: connectorQuestion.toolCallId })
						.from(connectorQuestion)
						.innerJoin(toolCall, eq(toolCall.id, connectorQuestion.toolCallId))
						.where(eq(toolCall.chatId, chatId)),
				);
				if (asked) return { toolCallId: asked.toolCallId, questionId: asked.id };
				await new Promise((resolve) => setTimeout(resolve, 25));
			}
			throw new Error("The connector's question was never asked");
		};

		/** The chat's tool call as `memberId`, its asker unless given, reads it. */
		const shownCall = async (memberId = askerId) => {
			const { messages } = await chatsAs(memberId).get(chatId);
			return messages.flatMap((shown) => shown.parts).find((part) => part.type === "tool_call");
		};

		it("puts the server's question to the asker and gives the server their answer", async () => {
			const { connectorTools, connect, told } = await askingConnector();
			const { model, requests } = calling(CALL_TOOL, { tool: "wiki__find", arguments: {} });

			const running = loop.runTurn(chatId, { model, connectorTools, events });
			const asked = await askedQuestion();
			expect(await shownCall()).toMatchObject({
				question: { askerId, status: "pending", settledAt: null },
			});
			expect((await chatsAs(askerId).approvals(workspaceId)).waiting).toMatchObject([
				{ question: { id: asked.questionId, message: "Which space?", request: spaceForm } },
			]);
			await chatsAs(askerId).answerQuestion({
				...asked,
				answer: { action: "accept", content: { space: "Design" } },
			});
			await running;

			expect(connect).toHaveBeenCalledWith(expect.anything(), expect.anything(), {
				takesQuestions: true,
			});
			expect(told).toEqual([{ action: "accept", content: { space: "Design" } }]);
			expect(JSON.stringify(toolResultFor(requests[1], "sdk-1"))).toContain("Design");
			expect(await shownCall()).toMatchObject({
				status: "completed",
				question: { status: "answered", settledAt: expect.any(String) },
			});
			// Once the server has the answer, what the asker typed is kept nowhere.
			const [kept] = await onDatabase((db) =>
				db
					.select({ content: connectorQuestion.content })
					.from(connectorQuestion)
					.where(eq(connectorQuestion.id, asked.questionId)),
			);
			expect(kept).toEqual({ content: null });
		});

		it("neither lists nor takes an answer to a question past its wait", async () => {
			const { toolCallId, questionId } = await seedConnectorQuestion(chatId, botId, askerId);
			await onDatabase((db) =>
				db
					.update(connectorQuestion)
					.set({ askedAt: new Date(Date.now() - 11 * 60_000) })
					.where(eq(connectorQuestion.id, questionId)),
			);

			expect((await chatsAs(askerId).approvals(workspaceId)).waiting).toEqual([]);
			await expect(
				chatsAs(askerId).answerQuestion({ toolCallId, questionId, answer: { action: "decline" } }),
			).rejects.toMatchObject({ _tag: "ConnectorQuestionClosed" });
		});

		it("lists the question as waiting on the asker alone until it is answered", async () => {
			const { connectorTools } = await askingConnector();
			const { model } = calling(CALL_TOOL, { tool: "wiki__find", arguments: {} });
			const editor = await seedMember(workspaceId, "editor");

			const running = loop.runTurn(chatId, { model, connectorTools, events });
			const asked = await askedQuestion();
			expect((await chatsAs(askerId).approvals(workspaceId)).waiting).toMatchObject([
				{ call: { id: asked.toolCallId, question: { id: asked.questionId, status: "pending" } } },
			]);
			expect(await chatsAs(askerId).attention(workspaceId)).toMatchObject({ waitingApprovals: 1 });
			expect((await chatsAs(editor).approvals(workspaceId)).waiting).toEqual([]);
			// Others in the chat see that it waits on the asker, never what it asks.
			expect(await shownCall(editor)).toMatchObject({ question: { status: "pending" } });
			expect(JSON.stringify(await shownCall(editor))).not.toContain("Which space?");
			const onTheChat = delivered.filter(({ stream }) => stream === chatStream(chatId));
			expect(JSON.stringify(onTheChat)).not.toContain("Which space?");
			await chatsAs(askerId).answerQuestion({ ...asked, answer: { action: "decline" } });
			await running;

			expect((await chatsAs(askerId).approvals(workspaceId)).waiting).toEqual([]);
			expect(await chatsAs(askerId).attention(workspaceId)).toMatchObject({ waitingApprovals: 0 });
		});

		it("takes an answer only from the asker, and only one that fills in the form", async () => {
			const { connectorTools, told } = await askingConnector();
			const { model } = calling(CALL_TOOL, { tool: "wiki__find", arguments: {} });
			const editor = await seedMember(workspaceId, "editor");

			const running = loop.runTurn(chatId, { model, connectorTools, events });
			const asked = await askedQuestion();
			await expect(
				chatsAs(editor).answerQuestion({
					...asked,
					answer: { action: "accept", content: { space: "Design" } },
				}),
			).rejects.toMatchObject({ _tag: "ActionForbidden" });
			await expect(
				chatsAs(askerId).answerQuestion({
					...asked,
					answer: { action: "accept", content: {} },
				}),
			).rejects.toMatchObject({ _tag: "AnswerDoesNotFit", userMessage: "Fill in Space." });
			await chatsAs(askerId).answerQuestion({ ...asked, answer: { action: "decline" } });
			await running;

			expect(told).toEqual([{ action: "decline" }]);
			await expect(
				chatsAs(askerId).answerQuestion({ ...asked, answer: { action: "decline" } }),
			).rejects.toMatchObject({ _tag: "ConnectorQuestionClosed" });
		});

		it("tells the server nobody answered once the asker writes a new message instead", async () => {
			const { connectorTools, told } = await askingConnector();
			const { model } = calling(CALL_TOOL, { tool: "wiki__find", arguments: {} });

			const running = loop.runTurn(chatId, { model, connectorTools, events });
			await askedQuestion();
			await chatsAs(askerId).send({
				chatId,
				retryKey: randomUUID(),
				message: "Never mind, look in every space.",
			});
			await running;

			expect(told).toEqual([{ action: "cancel" }]);
			expect(await shownCall()).toMatchObject({
				question: { status: "closed", closedBecause: "newMessage" },
			});
		});

		it("still gives the server an answer sent just before the asker's new message", async () => {
			const { connectorTools, told } = await askingConnector();
			const { model } = calling(CALL_TOOL, { tool: "wiki__find", arguments: {} });
			const time = await controlledClock();
			// The answer's event never arrives, so the call has yet to take it when the message does.
			const deaf = EventBus.inProcess();

			const running = loop.runTurn(
				chatId,
				{ model, connectorTools, events: deaf },
				{ clock: time.clock },
			);
			const asked = await askedQuestion();
			await chatsAs(askerId).answerQuestion({
				...asked,
				answer: { action: "accept", content: { space: "Design" } },
			});
			await chatsAs(askerId).send({
				chatId,
				retryKey: randomUUID(),
				message: "Thanks, look in Archive too.",
			});
			await time.waiting(1, Duration.seconds(15));
			await time.adjust(Duration.seconds(15));
			await running;

			expect(told).toEqual([{ action: "accept", content: { space: "Design" } }]);
		});

		it("tells the server nobody answered, and closes the question, once its call ends", async () => {
			const { connectorTools, told, endCall } = await askingConnector();
			const { model } = calling(CALL_TOOL, { tool: "wiki__find", arguments: {} });

			const running = loop.runTurn(chatId, { model, connectorTools, events });
			const asked = await askedQuestion();
			endCall();
			await running;

			expect(told).toEqual([{ action: "cancel" }]);
			expect(await shownCall()).toMatchObject({
				question: { status: "closed", closedBecause: "callEnded" },
			});
			expect((await chatsAs(askerId).approvals(workspaceId)).waiting).toEqual([]);
			await expect(
				chatsAs(askerId).answerQuestion({ ...asked, answer: { action: "decline" } }),
			).rejects.toMatchObject({ _tag: "ConnectorQuestionClosed" });
		});

		it("closes the question and tells the server nobody answered when the turn is interrupted", async () => {
			const { connectorTools, told } = await askingConnector();
			const { model } = calling(CALL_TOOL, { tool: "wiki__find", arguments: {} });

			const running = loop.runTurn(chatId, { model, connectorTools, events });
			const asked = await askedQuestion();
			const [call] = await onDatabase((db) =>
				db
					.select({ turnId: toolCall.turnId })
					.from(toolCall)
					.where(eq(toolCall.id, asked.toolCallId)),
			);
			if (!call) throw new Error("No call asked");
			await chatsAs(askerId).interruptTurn({ chatId, turnId: call.turnId });
			await expect(
				chatsAs(askerId).answerQuestion({ ...asked, answer: { action: "decline" } }),
			).rejects.toMatchObject({ _tag: "ConnectorQuestionClosed" });
			await running;

			expect(told).toEqual([{ action: "cancel" }]);
			expect(await shownCall()).toMatchObject({
				question: { status: "closed", closedBecause: "interrupted" },
			});
		});

		it("hears an answer whose event never reaches the waiting call, by reading it", async () => {
			const { connectorTools, told } = await askingConnector();
			const { model } = calling(CALL_TOOL, { tool: "wiki__find", arguments: {} });
			const time = await controlledClock();
			// A bus nothing is published on, as in a process the answer's event never reached.
			const deaf = EventBus.inProcess();

			const running = loop.runTurn(
				chatId,
				{ model, connectorTools, events: deaf },
				{ clock: time.clock },
			);
			const asked = await askedQuestion();
			await chatsAs(askerId).answerQuestion({ ...asked, answer: { action: "decline" } });
			await time.waiting(1, Duration.seconds(15));
			await time.adjust(Duration.seconds(15));
			await running;

			expect(told).toEqual([{ action: "decline" }]);
		});

		it("still gives the server an answer that lands as the ten minutes run out", async () => {
			const { connectorTools, told } = await askingConnector();
			const { model } = calling(CALL_TOOL, { tool: "wiki__find", arguments: {} });
			const time = await controlledClock();
			const deaf = EventBus.inProcess();

			const running = loop.runTurn(
				chatId,
				{ model, connectorTools, events: deaf },
				{ clock: time.clock },
			);
			const asked = await askedQuestion();
			await time.waiting(1, Duration.minutes(10));
			await chatsAs(askerId).answerQuestion({
				...asked,
				answer: { action: "accept", content: { space: "Design" } },
			});
			await time.adjust(Duration.minutes(10));
			await running;

			expect(told).toEqual([{ action: "accept", content: { space: "Design" } }]);
		});

		it("gives up on an answer after ten minutes", async () => {
			const { connectorTools, told } = await askingConnector();
			const { model } = calling(CALL_TOOL, { tool: "wiki__find", arguments: {} });
			const time = await controlledClock();

			const running = loop.runTurn(
				chatId,
				{ model, connectorTools, events },
				{ clock: time.clock },
			);
			await askedQuestion();
			await time.waiting(1, Duration.minutes(10));
			await time.adjust(Duration.minutes(10));
			await running;

			expect(told).toEqual([{ action: "cancel" }]);
			expect(await shownCall()).toMatchObject({
				question: { status: "closed", closedBecause: "timedOut" },
			});
		});

		it("opens a page's question as one, with nothing to fill in", async () => {
			const page: QuestionRequest = { mode: "url", url: "https://wiki.example.com/connect" };
			const { connectorTools, told } = await askingConnector(page);
			const { model } = calling(CALL_TOOL, { tool: "wiki__find", arguments: {} });

			const running = loop.runTurn(chatId, { model, connectorTools, events });
			const asked = await askedQuestion();
			expect((await chatsAs(askerId).approvals(workspaceId)).waiting).toMatchObject([
				{ question: { request: page, status: "pending" } },
			]);
			await chatsAs(askerId).answerQuestion({ ...asked, answer: { action: "accept" } });
			await running;

			expect(told).toEqual([{ action: "accept" }]);
		});

		it("never lets a server ask in an automation's run, which nobody is there to answer", async () => {
			const { connectorTools, connect, told } = await askingConnector();
			const ready = loop;
			const principal = await chatsAs(askerId).principal();
			const [found] = await onDatabase((db) =>
				db
					.select({ projectId: connector.projectId })
					.from(connector)
					.where(eq(connector.id, connectorId)),
			);
			if (!found?.projectId) throw new Error("The connector has no project");
			const { automation } = await ready.call(principal, "automations.create", {
				projectId: found.projectId,
				name: "Nightly",
				instructions: "Look through the wiki.",
				triggers: [],
			});
			const run = await ready.call(principal, "automations.run", {
				projectId: found.projectId,
				automationId: automation.id,
				requestId: randomUUID(),
			});
			await startRunning(
				onPostgres(Context.get(ready.services, AutomationRunner.Service)),
				automation.id,
			);
			const { model } = calling(CALL_TOOL, { tool: "wiki__find", arguments: {} });

			await ready.runTurn(run.chatId, { model, connectorTools, events });

			expect(connect).toHaveBeenCalledWith(expect.anything(), expect.anything(), {
				takesQuestions: false,
			});
			expect(told).toEqual(["nobody to ask"]);
		});
	},
);
