import { ResourceHidden } from "@sugabots/contracts/errors/proofs";
import { projectsContracts } from "@sugabots/contracts/operations/projects";
import { Effect } from "effect";
import type { Principal } from "../../principal.ts";
import { approvalRule, proveApproved } from "../../proofs/approved.ts";
import { proveInWorkspace } from "../../proofs/in-workspace.ts";
import { type Named, named } from "../../proofs/proof.ts";
import { proveReachesBot } from "../../proofs/reaches-bot.ts";
import { underWorkspaceLock } from "../../proofs/workspace-lock.ts";
import { proveCanCreateProjects } from "../../proofs/workspace-permissions.ts";
import { checkProjectBotVisibility } from "../../workspaces/projects/project.ts";
import { Projects } from "../../workspaces/projects/projects.ts";
import { workspaceIdOf } from "../../workspaces/workspace-reference.ts";
import { defineOperation, unexpectedApprovalProof } from "../operation.ts";

/** Approve the exact project settings, including the optional first bot. */
export const create = defineOperation(
	projectsContracts["projects.create"],
	(principal, input, call) =>
		Effect.gen(function* () {
			const projects = yield* Projects.Service;
			const workspaceId = yield* workspaceIdOf(input.workspace);
			return yield* named(call, input, (call, approvedInput) => {
				const proveCreation = <P, W>(principal: Named<P, Principal>, workspace: Named<W, string>) =>
					Effect.gen(function* () {
						const canCreate = yield* proveCanCreateProjects(
							yield* proveInWorkspace(principal, workspace),
						);
						const { leadBotId } = approvedInput.value;
						if (leadBotId) {
							yield* named(leadBotId, (bot) =>
								Effect.gen(function* () {
									const first = yield* proveReachesBot(principal, bot);
									if (first.workspace !== workspace.value)
										return yield* new ResourceHidden({ resource: "bot" });
									if (call.value.kind === "approvalCheck")
										yield* checkProjectBotVisibility(first.facts.visibility);
								}),
							);
						}
						const approved = yield* proveApproved(
							principal,
							call,
							approvalRule("projects.create"),
							approvedInput,
							workspace,
						);
						return { canCreate, approved };
					});

				if (call.value.kind === "approvalCheck") {
					return named(principal, workspaceId, (principal, workspace) =>
						proveCreation(principal, workspace).pipe(Effect.andThen(unexpectedApprovalProof)),
					);
				}
				return underWorkspaceLock(principal, workspaceId, (lock) =>
					Effect.gen(function* () {
						const { canCreate, approved } = yield* proveCreation(lock.principal, lock.workspace);
						return yield* projects.create(lock, canCreate, approved);
					}),
				);
			});
		}),
);
