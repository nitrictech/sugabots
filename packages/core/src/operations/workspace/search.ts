import { workspaceContracts } from "@sugabots/contracts/operations/workspace";
import { Effect } from "effect";
import { WorkspaceSearch } from "../../chats/chats/workspace-search.ts";
import { proveReachSet } from "../../proofs/reach-set.ts";
import { defineOperation } from "../operation.ts";
import { readingWorkspace } from "../workspace-openings.ts";

export const search = defineOperation(workspaceContracts["workspaces.search"], (principal, input) =>
	Effect.gen(function* () {
		const searches = yield* WorkspaceSearch.Service;
		return yield* readingWorkspace(principal, input.workspace, (canRead) =>
			searches.search(proveReachSet(canRead.inWorkspace), input.query, WorkspaceSearch.forMembers),
		);
	}),
);
