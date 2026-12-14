import { ToolApprovalConflict, ToolApprovalNotFound } from "@sugabots/contracts/errors/approvals";
import { AnswerDoesNotFit, ConnectorQuestionClosed } from "@sugabots/contracts/errors/connectors";
import { Effect } from "effect";
import { query, serviceOperations, transaction } from "../../database/database.ts";
import { approvalCutoff } from "./approval-withdrawals.ts";
import { TurnSignals } from "./signals.ts";
import { TurnStore } from "./store.ts";
import { lockCurrentApproval, readCurrentApproval } from "./tool-calls/pending-approval.ts";
import { ToolCallStore } from "./tool-calls/store.ts";
import type { Turns } from "./turns.ts";

/**
 * `Turns.Controls`: members deciding the tool calls a turn parked for
 * approval, once `CanDecide` has found them its approver; its asker steering
 * it, once `CanSteer` has, and answering its connectors' questions, once
 * `CanAnswer` has; and interrupting it, once `CanInterrupt` has. The
 * turn reading their decisions and running what they allowed is
 * `ApprovedToolCalls`.
 */
export const makeControls = Effect.gen(function* () {
	const operation = yield* serviceOperations<Turns.ControlsInterface>("Turns.Controls");
	const toolCalls = yield* ToolCallStore.Service;
	const turns = yield* TurnStore.Service;
	const signals = yield* TurnSignals.Service;
	return {
		decide: (isMember, canDecide, shownApprovalId, decision, allow, checkConnector) =>
			operation(
				"decide",
				Effect.gen(function* () {
					const callId = canDecide.call.value;

					const connectorCheck = yield* Effect.gen(function* () {
						if (decision !== "allow_once" || !checkConnector) return;
						const candidate = yield* Effect.option(
							requirePendingApproval(
								query((db) => readCurrentApproval(db, callId, shownApprovalId)),
							),
						);
						if (candidate._tag === "None" || !candidate.value.call.connectorId) return;
						return yield* checkConnector(candidate.value.call, candidate.value.executionNumber);
					}).pipe(Effect.result);
					const conflict = yield* transaction(
						Effect.gen(function* () {
							const candidate = yield* requirePendingApproval(
								lockCurrentApproval(callId, shownApprovalId),
							);
							const approvalId = shownApprovalId;
							const reason =
								decision === "deny"
									? undefined
									: ((yield* allow(canDecide, candidate.call, candidate.executionNumber)) ??
										(yield* Effect.fromResult(connectorCheck)));
							if (reason) {
								const conflict = new ToolApprovalConflict({ reason });
								yield* toolCalls.withdrawPending(
									candidate.call.turnId,
									{ userMessage: conflict.userMessage, closedBecause: reason },
									approvalId,
								);
								yield* signals.withdraw({ executionId: candidate.executionId, approvalId });
								return conflict;
							}
							const decided = { decision, memberId: isMember.member };
							// The decision and its signal commit together, so the first decision stands.
							const recorded = yield* toolCalls.recordDecision({
								chatId: candidate.call.chatId,
								approvalId,
								decision: decided,
							});
							if (!recorded) return yield* new ToolApprovalConflict();
							return yield* signals.decide({
								executionId: candidate.executionId,
								approvalId,
								decision: decided,
							});
						}),
					);
					// Fail after the withdrawal commits.
					if (conflict) return yield* conflict;
					return undefined;
				}),
			),

		steer: (canSteer, steer) =>
			operation(
				"steer",
				transaction(
					Effect.gen(function* () {
						const steered = yield* turns.steer(canSteer.turn.value, steer);
						if (steered._tag === "NotSteered") return false;
						// The asker wrote instead of answering, so the call goes on without them.
						yield* toolCalls.closeTurnQuestions(canSteer.turn.value, "newMessage");
						// Sent in the steer's transaction, as a decision is, so the turn hears
						// its approvals were withdrawn only if the steer commits.
						const withdrawn = steered.withdrawn;
						if (withdrawn) {
							yield* Effect.forEach(
								withdrawn.approvalIds,
								(approvalId) =>
									signals.withdraw({ executionId: withdrawn.executionId, approvalId }),
								{ discard: true },
							);
						}
						return true;
					}),
				),
			),

		answer: (canAnswer, answer) =>
			operation(
				"answer",
				Effect.gen(function* () {
					const outcome = yield* toolCalls.answerQuestion(
						canAnswer.call,
						canAnswer.question.value,
						answer,
					);
					if (outcome._tag === "Closed") return yield* new ConnectorQuestionClosed();
					if (outcome._tag === "DoesNotFit")
						return yield* new AnswerDoesNotFit({ problem: outcome.problem });
				}),
			),

		interrupt: (canInterrupt) =>
			operation(
				"interrupt",
				transaction(
					Effect.gen(function* () {
						const { executionToTell } = yield* turns.interrupt(canInterrupt.turn.value);
						// Its call stops before anyone could answer, so its questions close now.
						yield* toolCalls.closeTurnQuestions(canInterrupt.turn.value, "interrupted");
						if (executionToTell) yield* signals.cancel(executionToTell);
					}),
				),
			),
	} satisfies Turns.ControlsInterface;
});

function requirePendingApproval(read: ReturnType<typeof lockCurrentApproval>) {
	return Effect.gen(function* () {
		const candidate = yield* read;
		if (!candidate) return yield* new ToolApprovalNotFound();
		if (!candidate.pending) return yield* new ToolApprovalConflict();
		if (
			!candidate.executionId ||
			(candidate.call.approvalAskedAt ?? candidate.call.startedAt) <= (yield* approvalCutoff)
		)
			return yield* new ToolApprovalNotFound();
		return { ...candidate, executionId: candidate.executionId };
	});
}
