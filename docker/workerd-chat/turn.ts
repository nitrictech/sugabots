import { type StreamEvent, streamEvent } from "../../packages/contracts/src/events.ts";
import {
	APPROVAL_LIFETIME_DAYS,
	type BotParticipant,
	type MemberParticipant,
	type Message,
	type ToolCallPart,
} from "../../packages/contracts/src/messages.ts";
import {
	TURN_INTERRUPTED,
	TurnEvent,
	type TurnState,
	transition as transitionTurn,
	turnStoppedUnexpectedly,
} from "../../packages/core/src/chats/turns/lifecycle.ts";
import {
	isFinished,
	ToolCallEvent,
	type ToolCallState,
	transition as transitionCall,
} from "../../packages/core/src/chats/turns/tool-calls/lifecycle.ts";
import { userText } from "../../packages/errors/src/index.ts";
import { type Brief, startChat } from "./model.ts";

export const approvalLifetimeMs = APPROVAL_LIFETIME_DAYS * 24 * 60 * 60 * 1000;
const approvalExpired = userText`This approval expired before anyone decided it.`;
export const root = "019a0000-0000-7000-8000-000000000001";

export const bot: BotParticipant = {
	id: "019a0000-0000-7000-8000-000000000002",
	kind: "bot",
	name: "Fern",
	handle: "fern",
	color: "green",
	eyes: "pill",
	shape: "circle",
};

export type Call = {
	id: string;
	approvalId: string;
	providerId: string;
	input: Brief;
	target: string;
	deliveries: number;
	state: ToolCallState;
	startedAt: string;
	expiresAt: number;
	decision?: { name: string; at: string };
	finishedAt: string | null;
};

export type Turn = {
	id: string;
	asker: string;
	message: Message;
	reply: Message;
	state: TurnState;
	call?: Call;
	execution: number;
	inFlight: boolean;
};

export function openTurn(
	chatId: string,
	asker: string,
	author: MemberParticipant | BotParticipant,
	content: string,
	retryKey: string,
): Turn {
	const id = crypto.randomUUID();
	const createdAt = new Date().toISOString();
	return {
		id,
		asker,
		execution: 0,
		inFlight: false,
		message: {
			chatId,
			id: crypto.randomUUID(),
			author,
			content,
			retryKey,
			createdAt,
			status: "complete",
			parts: [{ type: "text", text: content }],
		},
		reply: {
			chatId,
			id: crypto.randomUUID(),
			author: bot,
			createdAt,
			status: "writing",
			parts: [],
			content: "",
		},
		state: {
			status: "running",
			executionId: id,
			endRequested: null,
			runs: 1,
			waited: false,
			writeOrDeleteStarted: false,
		},
	};
}

export function change(turn: Turn, event: TurnEvent) {
	const result = transitionTurn(turn.state, event);
	if (result._tag === "Refused") throw new Error(result.reason);
	turn.state = result.state;
}

export function changeCall(call: Call, event: ToolCallEvent) {
	const result = transitionCall(call.state, event);
	if (result._tag === "Refused") throw new Error(result.reason);
	call.state = result.state;
	if (isFinished(call.state.status)) call.finishedAt = new Date().toISOString();
}

export function ask(turn: Turn, request: { input: Brief; providerId: string }, lifetimeMs: number) {
	change(turn, TurnEvent.Suspend());
	turn.call = {
		...request,
		id: crypto.randomUUID(),
		approvalId: crypto.randomUUID(),
		target: crypto.randomUUID(),
		deliveries: 0,
		startedAt: new Date().toISOString(),
		finishedAt: null,
		expiresAt: Date.now() + lifetimeMs,
		state: {
			status: "awaiting_approval",
			approvalStatus: "pending",
			approvalClosedBecause: null,
			decidedById: null,
			output: null,
			error: null,
		},
	};
	return callEvent(turn, turn.call, "tool_call.started");
}

export function callEvent(
	turn: Turn,
	call: Call,
	event: "tool_call.started" | "tool_call.updated" | "tool_call.completed",
) {
	const { state } = call;
	if (!state.approvalStatus) throw new Error("Missing approval");
	const toolCall: ToolCallPart = {
		type: "tool_call",
		id: call.id,
		tool: startChat.botLoop.tool,
		input: call.input,
		atOffset: 0,
		startedAt: call.startedAt,
		finishedAt: call.finishedAt,
		status: state.status,
		output: state.output,
		error: state.error,
		approval: {
			id: call.approvalId,
			status: state.approvalStatus,
			approvers: "chat",
			decidedAt: call.decision?.at ?? null,
			decidedByName: call.decision?.name ?? null,
			closedBecause: state.approvalClosedBecause ?? undefined,
		},
	};
	turn.reply = { ...turn.reply, parts: [toolCall] };
	return streamEvent(event, { chatId: turn.message.chatId, messageId: turn.reply.id, toolCall });
}

export function interrupt(turn: Turn) {
	change(turn, TurnEvent.Interrupt({ request: "interrupted" }));
	if (turn.state.status === "running") change(turn, TurnEvent.EndAsRequested());
}

export function finish(turn: Turn, content = "") {
	const events: StreamEvent[] = [];
	const { state, call, execution } = turn;
	const expired = state.endRequested === "approval_expired";
	const { chatId, id: messageId } = turn.reply;
	const finishedAt = new Date().toISOString();
	const error = state.status === "failed" ? state.userMessage : undefined;
	if (call && !isFinished(call.state.status)) {
		changeCall(
			call,
			ToolCallEvent.Abandon({
				userMessage: expired ? approvalExpired : (error ?? TURN_INTERRUPTED),
				closedBecause: expired ? "approvalExpired" : error ? "replyFailed" : "botStopped",
			}),
		);
		events.push(callEvent(turn, call, "tool_call.completed"));
	}
	const status = error ? "failed" : state.status === "done" ? "complete" : "cancelled";
	const parts = turn.reply.parts;
	if (content) parts.push({ type: "text", text: content });
	turn.reply = { ...turn.reply, execution, status, content, finishedAt, parts, error };
	turn.inFlight = false;
	events.push(
		error
			? streamEvent("message.failed", { chatId, messageId, execution, error })
			: streamEvent("message.completed", {
					chatId,
					messageId,
					execution,
					content,
					finishedAt,
					status,
				}),
		streamEvent("turn.completed", { chatId }),
	);
	return events;
}

export function failedStep(turn: Turn, cause: unknown) {
	const reference = crypto.randomUUID();
	console.error("Step failed", reference, cause);
	change(turn, TurnEvent.Fail({ userMessage: turnStoppedUnexpectedly(reference) }));
	return finish(turn);
}
