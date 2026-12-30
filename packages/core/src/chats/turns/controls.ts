import { ToolApprovalConflict, ToolApprovalNotFound } from "@sugabots/contracts/errors/approvals";
import { ActionForbidden } from "@sugabots/contracts/errors/proofs";
import { Effect } from "effect";
import { query, serviceOperations, transaction } from "../../database/database.ts";
import { named } from "../../proofs/proof.ts";
import { proveReachesProject } from "../../proofs/reaches-project.ts";
import { proveSignedInUser } from "../../proofs/signed-in-user.ts";
import { type HoldsWorkspaceLock, underWorkspaceLock } from "../../proofs/workspace-lock.ts";
import { saveDirectChatAccess } from "../../workspaces/projects/direct-chat-access.ts";
import { approvalCutoff } from "./approval-withdrawals.ts";
import { TurnSignals } from "./signals.ts";
import { TurnStore } from "./store.ts";
import type { ApprovalDecision } from "./tool-calls/lifecycle.ts";
import {
	lockCurrentApproval,
	pendingPageReads,
	readCurrentApproval,
} from "./tool-calls/pending-approval.ts";
import { ToolCallStore } from "./tool-calls/store.ts";
import type { Turns } from "./turns.ts";

/**
 * `Turns.Controls` lets members decide calls with `CanDecide` and the asker
 * steer a turn with `CanSteer`. `ApprovedToolCalls` reads their decisions and
 * runs the calls they allowed.
 */
export const makeControls = Effect.gen(function* () {
	const operation = yield* serviceOperations<Turns.ControlsInterface>("Turns.Controls");
	const toolCalls = yield* ToolCallStore.Service;
	const turns = yield* TurnStore.Service;
	const signals = yield* TurnSignals.Service;
	return {
		decide: (signedIn, canDecide, approvalId, decision, allow, checkConnector) =>
			operation(
				"decide",
				Effect.gen(function* () {
					const callId = canDecide.call.value;
					const remember = decision === "allow_chat" || decision === "allow_always";
					const home = canDecide.webPages;
					if (remember && !home) return yield* new ActionForbidden({ proof: "CanDecide" });

					const connectorCheck = yield* Effect.gen(function* () {
						if (decision !== "allow_once" || !checkConnector) return;
						const candidate = yield* Effect.option(
							requirePendingApproval(query((db) => readCurrentApproval(db, callId, approvalId))),
						);
						if (candidate._tag === "None" || !candidate.value.call.connectorId) return;
						return yield* checkConnector(candidate.value.call, candidate.value.executionNumber);
					}).pipe(Effect.result);
					const answer = Effect.gen(function* () {
						const candidate = yield* requirePendingApproval(
							lockCurrentApproval(callId, approvalId),
						);
						// The workflow waits for every page in this reply before it can continue.
						let ids = [approvalId];
						if (remember) {
							const revision = candidate.call.approvalResolvedTargets?.webPageBotRevision;
							if (revision == null) return yield* new ActionForbidden({ proof: "CanDecide" });
							ids = yield* pendingPageReads(candidate.call.turnId, revision);
							if (!ids.includes(approvalId)) return yield* new ToolApprovalConflict();
						}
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
						const decided: ApprovalDecision = {
							decision: decision === "deny" ? "deny" : "allow_once",
							memberId: signedIn.userId,
						};
						for (const id of ids) {
							const recorded = yield* toolCalls.recordDecision({
								chatId: candidate.call.chatId,
								approvalId: id,
								decision: decided,
							});
							if (!recorded) return yield* new ToolApprovalConflict();
							yield* signals.decide({
								executionId: candidate.executionId,
								approvalId: id,
								decision: decided,
							});
						}
						return undefined;
					});
					// Take the same lock as a settings edit, before locking the turn.
					// A failed or stale approval must never change future permissions.
					const conflict = yield* remember && home
						? underWorkspaceLock(signedIn.principal.value, home.workspace, (lock) =>
								answer.pipe(
									Effect.tap((conflict) =>
										conflict ? Effect.void : rememberWebPages(lock, home, decision),
									),
								),
							)
						: transaction(answer);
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

function rememberWebPages<P, W>(
	lock: HoldsWorkspaceLock<P, W>,
	home: { project: string; chat: string },
	decision: "allow_always" | "allow_chat",
) {
	return named(home.project, (project) =>
		Effect.gen(function* () {
			const user = yield* proveSignedInUser(lock.principal);
			const reach = yield* proveReachesProject(lock.principal, project);
			yield* saveDirectChatAccess(lock, user, reach, (settings) => ({
				...settings,
				webPages:
					decision === "allow_always" || settings.webPages === "all"
						? "all"
						: [...new Set([...(settings.webPages ?? []), home.chat])],
			}));
		}).pipe(
			Effect.catchTags({
				BotCannotReach: () => Effect.fail(new ActionForbidden({ proof: "CanDecide" })),
				DirectChatAccessChanged: () =>
					Effect.fail(new ToolApprovalConflict({ reason: "projectAccessChanged" })),
			}),
		),
	);
}
