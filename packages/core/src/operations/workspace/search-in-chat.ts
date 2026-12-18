import { ResourceHidden } from "@sugabots/contracts/errors/proofs";
import { workspaceContracts } from "@sugabots/contracts/operations/workspace";
import { Effect } from "effect";
import { WorkspaceSearch } from "../../chats/chats/workspace-search.ts";
import { recordTurnSources } from "../../chats/turns/turns.ts";
import { approvalRule, proveApproved } from "../../proofs/approved.ts";
import { proveInWorkspace } from "../../proofs/in-workspace.ts";
import { named } from "../../proofs/proof.ts";
import { proveReachSet } from "../../proofs/reach-set.ts";
import { defineOperation } from "../operation.ts";

/**
 * A bot's search of the workspace it works in, finding only what its turn
 * reaches within its bounds, as `chats.searchHistory` finds chats.
 */
export const searchInChat = defineOperation(
	workspaceContracts["workspaces.searchInChat"],
	(principal, input, call) =>
		Effect.gen(function* () {
			if (principal._tag !== "BotForAsker" && principal._tag !== "AutomationRun") {
				return yield* new ResourceHidden({ resource: "workspace" });
			}
			const searches = yield* WorkspaceSearch.Service;
			return yield* named(
				principal,
				principal.workspace,
				call,
				input,
				(principal, workspace, call, approvedInput) =>
					Effect.gen(function* () {
						const reach = proveReachSet(yield* proveInWorkspace(principal, workspace));
						const approved = yield* proveApproved(
							principal,
							call,
							approvalRule("workspaces.searchInChat"),
							approvedInput,
							workspace,
						);
						const found = yield* searches.search(
							reach,
							approved.input.query,
							WorkspaceSearch.forTurns,
						);
						yield* recordTurnSources(principal.value, {
							projects: Object.values(found).flatMap((hits) => hits.map((hit) => hit.projectId)),
						});
						return found;
					}),
			);
		}),
);
