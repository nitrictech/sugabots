import { DurableObject, RpcTarget } from "cloudflare:workers";
import type { DurableObjectState } from "@cloudflare/workers-types";
import { Effect, Schema } from "effect";
import { type StreamEvent, streamEvent } from "../../packages/contracts/src/events.ts";
import type { MemberParticipant, NewMessage } from "../../packages/contracts/src/messages.ts";
import type { approvalsContracts } from "../../packages/contracts/src/operations/approvals.ts";
import {
	MAX_TURN_RUNS,
	TurnEvent,
	unfinishedCallsMessage,
} from "../../packages/core/src/chats/turns/lifecycle.ts";
import {
	INTERRUPTED_CALL,
	ToolCallEvent,
} from "../../packages/core/src/chats/turns/tool-calls/lifecycle.ts";
import { requestStep, startChat } from "./model.ts";
import {
	approvalLifetimeMs,
	ask,
	bot,
	callEvent,
	change,
	changeCall,
	failedStep,
	finish,
	interrupt,
	openTurn,
	type Turn,
} from "./turn.ts";
import type { Bindings } from "./worker.ts";

type Decision = (typeof approvalsContracts)["approvals.decide"]["input"]["Type"];
const briefResult = (call: NonNullable<Turn["call"]>) =>
	Schema.decodeSync(startChat.output)({
		chat: { id: call.target, title: call.input.title },
	});
type Stored = { data: string };
type EventRow = { seq: number; data: string };
export type Delivery = {
	title: string;
	chatId: string;
	asker: string;
	callId: string;
	brief: string;
};

const recoveryDelayMs = 5000;
const immediateSteps = 2;
const heartbeatMs = 1000;
const decodeTurn = (row: Stored): Turn => JSON.parse(row.data);

export class Chat extends DurableObject<Bindings> {
	#chats = new Chats(this.ctx, this.env);
	get chats() {
		return this.#chats;
	}
	override alarm() {
		return this.#chats.alarm();
	}
}

type Publish = (asker: string, id: string, title: string) => boolean;

export class Chats extends RpcTarget {
	#ctx: DurableObjectState;
	#env: Bindings;
	#publish?: Publish;
	#sql;
	#followers = new Set<() => void>();
	#models = new Map<string, AbortController>();

	constructor(ctx: DurableObjectState, env: Bindings, publish?: Publish) {
		super();
		this.#ctx = ctx;
		this.#env = env;
		this.#publish = publish;
		this.#sql = ctx.storage.sql;
		this.#sql.exec(`
			CREATE TABLE IF NOT EXISTS turn (
				id TEXT PRIMARY KEY, chatId TEXT NOT NULL, asker TEXT NOT NULL, retryKey TEXT NOT NULL,
				data TEXT NOT NULL, wake INTEGER, UNIQUE(chatId, asker, retryKey)
			);
			CREATE INDEX IF NOT EXISTS due ON turn(wake) WHERE wake IS NOT NULL;
			CREATE UNIQUE INDEX IF NOT EXISTS calls ON turn(json_extract(data, '$.call.id'));
			CREATE TABLE IF NOT EXISTS event (
				chatId TEXT NOT NULL, seq INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY(chatId, seq)
			);
			CREATE TABLE IF NOT EXISTS model_request (
				turnId TEXT NOT NULL, execution INTEGER NOT NULL, status TEXT NOT NULL,
				PRIMARY KEY (turnId, execution)
			);
			CREATE VIRTUAL TABLE IF NOT EXISTS history USING fts5(chatId UNINDEXED, messageId UNINDEXED, content);
		`);
	}

	// SQL, event sequence and the next alarm change together. Never hold this
	// transaction over model I/O or a call to another object.
	async #commit<T>(write: () => T, admission?: "send" | "decision") {
		const steps: Turn[] = [];
		const result = await this.#ctx.storage.transaction(async (tx) => {
			const value = write();
			// Waiting for one alarm per request serializes unrelated model requests.
			// Claim a small batch with the admission. Even if the process dies
			// before waitUntil runs, the alarm can resume each persisted claim.
			if (admission && this.#publish && this.#env.FAULT !== "alarm-only") {
				while (steps.length + this.#models.size < immediateSteps) {
					const turn = this.#claim();
					if (!turn) break;
					steps.push(turn);
				}
			}
			const { wake } = this.#sql
				.exec<{ wake: number | null }>("SELECT MIN(wake) AS wake FROM turn WHERE wake IS NOT NULL")
				.one();
			if (wake === null) await tx.deleteAlarm();
			else await tx.setAlarm(wake);
			if (admission === "decision" && value === 202 && this.#env.FAULT === "rollback-decision") {
				throw new Error("Simulated decision rollback");
			}
			return value;
		});
		for (const turn of steps) this.#ctx.waitUntil(this.#execute(turn));
		for (const wake of this.#followers) wake();
		return result;
	}

	#save(turn: Turn, ...events: StreamEvent[]) {
		const wake =
			turn.state.status === "waiting"
				? turn.call?.expiresAt
				: turn.state.status === "running"
					? Date.now() + (turn.inFlight ? recoveryDelayMs : 0)
					: null;
		this.#sql.exec(
			`INSERT INTO turn(id, chatId, asker, retryKey, data, wake) VALUES(?,?,?,?,?,?)
			ON CONFLICT(id) DO UPDATE SET data = excluded.data, wake = excluded.wake`,
			turn.id,
			turn.message.chatId,
			turn.asker,
			turn.message.retryKey,
			JSON.stringify(turn),
			wake,
		);
		for (const event of events) {
			this.#sql.exec(
				"INSERT INTO event SELECT ?, coalesce(max(seq),0)+1, ? FROM event WHERE chatId=?",
				turn.message.chatId,
				JSON.stringify(event),
				turn.message.chatId,
			);
			if (event.type === "message.completed" && turn.reply.content)
				this.#sql.exec(
					"INSERT INTO history VALUES(?,?,?)",
					turn.message.chatId,
					turn.reply.id,
					turn.reply.content,
				);
		}
	}

	#find(id: string) {
		const row = this.#sql.exec<Stored>("SELECT data FROM turn WHERE id = ?", id).toArray()[0];
		return row && decodeTurn(row);
	}

	#open(turn: Turn) {
		const { message, reply } = turn;
		const { chatId } = message;
		this.#sql.exec("INSERT INTO history VALUES(?,?,?)", chatId, message.id, message.content);
		this.#save(
			turn,
			streamEvent("message.created", { chatId, message }),
			streamEvent("message.created", { chatId, message: reply }),
			streamEvent("turn.started", { chatId }),
		);
	}

	send(chatId: string, member: MemberParticipant, input: NewMessage) {
		return this.#commit(() => {
			const prior = this.#sql
				.exec<Stored>(
					"SELECT data FROM turn WHERE chatId=? AND asker=? AND retryKey=?",
					chatId,
					member.id,
					input.retryKey,
				)
				.toArray()[0];
			if (prior) {
				const { message } = decodeTurn(prior);
				return message.author.kind === "member" && message.content === input.message
					? { status: 201, message }
					: { status: 409 };
			}
			// Steering and joining are outside this experiment.
			if (
				this.#sql
					.exec(
						"SELECT 1 FROM turn WHERE chatId=? AND asker=? AND wake IS NOT NULL LIMIT 1",
						chatId,
						member.id,
					)
					.toArray().length
			)
				return { status: 409 };
			const turn = openTurn(chatId, member.id, member, input.message, input.retryKey);
			this.#open(turn);
			return { status: 201, message: turn.message };
		}, "send");
	}

	// The sending object allocates the target before dispatch. Re-delivery
	// after a lost response must still name the same brief and asker.
	startBrief(delivery: Delivery) {
		return this.#commit(() => {
			const first = this.#sql
				.exec<Stored>("SELECT data FROM turn ORDER BY rowid LIMIT 1")
				.toArray()[0];
			const { chatId, asker, brief, callId } = delivery;
			if (first) {
				const turn = decodeTurn(first);
				if (
					turn.asker !== asker ||
					turn.message.retryKey !== callId ||
					turn.message.content !== brief ||
					turn.message.author.kind !== "bot"
				)
					throw new Error("Conflicting brief");
				return "duplicate";
			}
			this.#open(openTurn(chatId, asker, bot, brief, callId));
			return "created";
		});
	}

	decide(chatId: string, member: MemberParticipant, input: Decision) {
		return this.#commit(() => {
			const row = this.#sql
				.exec<Stored>(
					"SELECT data FROM turn WHERE chatId=? AND json_extract(data, '$.call.id')=?",
					chatId,
					input.toolCallId,
				)
				.toArray()[0];
			if (!row) return 404;
			const turn = decodeTurn(row);
			const { call } = turn;
			if (turn.asker !== member.id) return 403;
			if (
				!call ||
				call.approvalId !== input.approvalId ||
				turn.state.status !== "waiting" ||
				call.expiresAt <= Date.now()
			)
				return 409;
			changeCall(
				call,
				ToolCallEvent.Decide({ decision: { decision: input.decision, memberId: member.id } }),
			);
			call.decision = { name: member.name, at: new Date().toISOString() };
			change(turn, TurnEvent.ResumeAfterApprovals());
			const decision = callEvent(
				turn,
				call,
				input.decision === "deny" ? "tool_call.completed" : "tool_call.updated",
			);
			if (input.decision === "allow_once" && this.#publish) {
				// In a single workspace database the grant check, publication, first
				// message, decision and tool result can all roll back together.
				if (!this.#publish(turn.asker, call.target, call.input.title)) return 403;
				changeCall(call, ToolCallEvent.BeginExecution());
				turn.state = { ...turn.state, writeOrDeleteStarted: true };
				this.#open(openTurn(call.target, turn.asker, bot, call.input.brief, call.id));
				changeCall(call, ToolCallEvent.Close({ outcome: { output: briefResult(call) } }));
				this.#save(turn, decision, callEvent(turn, call, "tool_call.completed"));
			} else this.#save(turn, decision);
			return 202;
		}, "decision");
	}

	async interrupt(chatId: string, memberId: string, managesProject: boolean, turnId: string) {
		const status = await this.#commit(() => {
			const turn = this.#find(turnId);
			if (!turn || turn.message.chatId !== chatId) return 404;
			if (turn.asker !== memberId && !managesProject) return 403;
			if (turn.state.status !== "running" && turn.state.status !== "waiting") return 202;
			if (turn.state.endRequested) return 202;
			const requested = streamEvent("turn.interrupt_requested", {
				chatId: turn.message.chatId,
				turnId,
			});
			if (turn.call?.state.status === "running") {
				// A committed dispatch must settle even if the parent is interrupted.
				change(turn, TurnEvent.Interrupt({ request: "interrupted" }));
				this.#save(turn, requested);
			} else {
				interrupt(turn);
				this.#sql.exec(
					"UPDATE model_request SET status='interrupted' WHERE turnId=? AND status='started'",
					turnId,
				);
				this.#save(turn, requested, ...finish(turn));
			}
			return 202;
		});
		if (status === 202) this.#models.get(turnId)?.abort();
		return status;
	}

	#claim() {
		const row = this.#sql
			.exec<Stored>(
				"SELECT data FROM turn WHERE wake <= ? ORDER BY wake, rowid LIMIT 1",
				Date.now(),
			)
			.toArray()[0];
		if (!row) return;
		const turn = decodeTurn(row);
		if (this.#models.has(turn.id)) {
			this.#save(turn);
			return;
		}
		const { call } = turn;
		if (turn.state.status === "waiting") {
			turn.state = { ...turn.state, endRequested: "approval_expired" };
			change(turn, TurnEvent.EndAsRequested());
			this.#save(turn, ...finish(turn));
			return;
		}
		const events: StreamEvent[] = [];
		if (call?.state.status === "awaiting_approval") {
			changeCall(call, ToolCallEvent.BeginExecution());
			turn.state = { ...turn.state, writeOrDeleteStarted: true };
			events.push(callEvent(turn, call, "tool_call.updated"));
		}
		if (call?.state.status === "running") {
			// Also count deliveries lost to a crash. An absent acknowledgment
			// never proves that the destination made no change.
			if (call.deliveries >= MAX_TURN_RUNS) {
				changeCall(call, ToolCallEvent.Close({ outcome: { error: INTERRUPTED_CALL } }));
				change(turn, TurnEvent.Abandon({ status: "failed", userMessage: INTERRUPTED_CALL }));
				this.#save(turn, callEvent(turn, call, "tool_call.completed"), ...finish(turn));
				return;
			}
			call.deliveries++;
		} else {
			this.#sql.exec(
				"UPDATE model_request SET status='unknown' WHERE turnId=? AND status='started'",
				turn.id,
			);
			change(turn, TurnEvent.BeginStep({ again: turn.inFlight }));
			if (turn.state.status === "failed") {
				this.#save(turn, ...finish(turn));
				return;
			}
			this.#sql.exec(
				"INSERT INTO model_request VALUES(?, ?, 'started')",
				turn.id,
				turn.execution + 1,
			);
			events.push(
				streamEvent("message.execution_started", {
					chatId: turn.message.chatId,
					messageId: turn.reply.id,
					execution: turn.execution + 1,
					content: "",
				}),
			);
		}
		turn.inFlight = true;
		turn.execution++;
		this.#save(turn, ...events);
		return turn;
	}

	async #deliver(asker: string, call: NonNullable<Turn["call"]>) {
		const result = await this.#env.WORKSPACE.getByName("proof").startBrief({
			title: call.input.title,
			asker,
			callId: call.id,
			chatId: call.target,
			brief: call.input.brief,
		});
		if (result === "revoked") return result;
		console.log("Brief accepted", result, call.target);
		if (this.#env.FAULT === "after-child")
			await new Promise((resolve) => setTimeout(resolve, 30000));
		return briefResult(call);
	}

	#owned(turn: Turn) {
		const current = this.#find(turn.id);
		return current?.state.status === "running" &&
			current.inFlight &&
			current.execution === turn.execution
			? current
			: undefined;
	}

	async alarm() {
		const turn = await this.#commit(() => this.#claim());
		if (turn) await this.#execute(turn);
	}

	async #execute(turn: Turn) {
		const { call } = turn;
		if (call?.state.status === "running") {
			// The claim already scheduled another attempt. Handle an RPC
			// rejection here so the runtime's alarm retry policy is immaterial.
			const output = await this.#deliver(turn.asker, call).catch((error) => {
				console.error("Delivery failed", call.id, call.deliveries, error);
			});
			if (!output) return;
			await this.#commit(() => {
				const current = this.#owned(turn);
				if (!current?.call) return;
				if (output === "revoked") {
					current.state = {
						...current.state,
						endRequested: current.state.endRequested ?? "lost_reach",
					};
					change(current, TurnEvent.EndAsRequested());
					changeCall(
						current.call,
						ToolCallEvent.Close({
							outcome: { error: unfinishedCallsMessage(current.state.endRequested) },
						}),
					);
				} else changeCall(current.call, ToolCallEvent.Close({ outcome: { output } }));
				current.inFlight = false;
				const event = callEvent(current, current.call, "tool_call.completed");
				if (current.state.endRequested) {
					if (current.state.status === "running") change(current, TurnEvent.EndAsRequested());
					this.#save(current, event, ...finish(current));
				} else this.#save(current, event);
			});
			return;
		}
		const controller = new AbortController();
		this.#models.set(turn.id, controller);
		try {
			const step = requestStep(
				turn.message.content,
				turn.message.author.kind === "member",
				call && { input: call.input, providerId: call.providerId, output: call.state.output },
			);
			const result = await Effect.runPromiseExit(step, { signal: controller.signal });
			await this.#commit(() => {
				const current = this.#owned(turn);
				if (!current) return;
				current.inFlight = false;
				this.#sql.exec(
					"UPDATE model_request SET status=? WHERE turnId=? AND execution=?",
					result._tag === "Failure" ? "failed" : "finished",
					turn.id,
					turn.execution,
				);
				if (result._tag === "Failure") this.#save(current, ...failedStep(current, result.cause));
				else if (result.value.input) {
					const lifetime = this.#env.FAULT === "expire" ? 1000 : approvalLifetimeMs;
					this.#save(current, ask(current, result.value, lifetime));
				} else {
					change(current, TurnEvent.Complete());
					this.#save(current, ...finish(current, result.value.text));
				}
			});
			if (result._tag === "Success" && result.value.text) console.log("Reply completed", turn.id);
		} finally {
			this.#models.delete(turn.id);
		}
	}

	view(chatId: string, title: string) {
		const turns = this.#sql
			.exec<Stored>("SELECT data FROM turn WHERE chatId=? ORDER BY rowid DESC LIMIT 50", chatId)
			.toArray()
			.map(decodeTurn);
		const requests = this.#sql
			.exec(
				"SELECT r.* FROM model_request r JOIN turn t ON r.turnId=t.id WHERE t.chatId=? ORDER BY r.rowid DESC LIMIT 100",
				chatId,
			)
			.toArray();
		return { title, turns, requests };
	}

	search(chatId: string | null, phrase: string) {
		return this.#sql
			.exec(
				"SELECT chatId, messageId, content FROM history WHERE (? IS NULL OR chatId=?) AND history MATCH ? ORDER BY rank LIMIT 20",
				chatId,
				chatId,
				`"${phrase.replaceAll('"', '""')}"`,
			)
			.toArray();
	}

	async events(chatId: string, after: number | null) {
		const { seq } = this.#sql
			.exec<{ seq: number }>("SELECT coalesce(max(seq),0) AS seq FROM event WHERE chatId=?", chatId)
			.one();
		if (after === null || after > seq) {
			return [{ seq, data: JSON.stringify(streamEvent(after === null ? "ready" : "reset")) }];
		}
		if (after === seq) {
			await new Promise<void>((resolve) => {
				const wake = () => {
					clearTimeout(timer);
					this.#followers.delete(wake);
					resolve();
				};
				const timer = setTimeout(wake, heartbeatMs);
				this.#followers.add(wake);
			});
		}
		return this.#sql
			.exec<EventRow>(
				"SELECT seq, data FROM event WHERE chatId=? AND seq > ? ORDER BY seq LIMIT 16",
				chatId,
				after,
			)
			.toArray();
	}
}
