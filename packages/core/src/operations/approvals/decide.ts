import type { ToolApprovalConflict } from "@sugabots/contracts/errors/approvals";
import type { ConnectorToolsUnavailable } from "@sugabots/contracts/errors/connectors";
import { ActionForbidden } from "@sugabots/contracts/errors/proofs";
import { approvalsContracts } from "@sugabots/contracts/operations/approvals";
import { Effect } from "effect";
import { Turns } from "../../chats/turns/turns.ts";
import { ComputerNetwork } from "../../computers/computer-network.ts";
import { proveCanDecide } from "../../proofs/can-decide.ts";
import { named } from "../../proofs/proof.ts";
import { proveSignedInUser } from "../../proofs/signed-in-user.ts";
import { defineOperation } from "../operation.ts";

/**
 * Deciding a call that waits for approval. Allowing a request to change a
 * computer, such as a host request, makes the change with the approver's own
 * authority, in the decision's transaction; the turn then reads what became
 * of it.
 */
export const makeDecide = <R, ConnectorRequirements>(
	checkApprovalPermission: (
		member: string,
		call: Turns.ApprovalCall,
		executionNumber: number,
	) => Effect.Effect<ToolApprovalConflict["reason"], ActionForbidden, R>,
	checkConnector: (
		member: string,
		call: Turns.ApprovalCall,
		executionNumber: number,
	) => Effect.Effect<
		ToolApprovalConflict["reason"],
		ActionForbidden | ConnectorToolsUnavailable,
		ConnectorRequirements
	>,
) =>
	defineOperation(approvalsContracts["approvals.decide"], (principal, input) =>
		named(principal, input.toolCallId, (principal, call) =>
			Effect.gen(function* () {
				const signedIn = yield* proveSignedInUser(principal);
				const canDecide = yield* proveCanDecide(signedIn, call);
				const controls = yield* Turns.Controls;
				const network = yield* ComputerNetwork.Service;
				return yield* controls.decide(
					signedIn,
					canDecide,
					input.approvalId,
					input.decision,
					(approver, call, executionNumber) => {
						// Older clients can allow a tool call without showing the publication warning.
						const publishes = call.approvalResolvedTargets?.instructionVisibility === "draft";
						if (publishes !== !!input.approveAndPublish)
							return Effect.fail(new ActionForbidden({ proof: "CanDecide" }));
						return approver.rule === "computerRequest"
							? network.grantHostRequest(signedIn, approver).pipe(
									Effect.as(undefined),
									Effect.catchTags({
										NoComputerProvider: () => Effect.succeed("noComputerProvider" as const),
										ApprovalRefused: () => Effect.succeed("computerUseChanged" as const),
										ComputerHostBlocked: () => Effect.succeed("hostBlocked" as const),
									}),
								)
							: checkApprovalPermission(signedIn.userId, call, executionNumber);
					},
					(call, executionNumber) => checkConnector(signedIn.userId, call, executionNumber),
				);
			}),
		),
	);
