import { workspaceContracts } from "@sugabots/contracts/operations/workspace";
import { Effect } from "effect";
import { Membership } from "../../workspaces/membership/membership.ts";
import { defineOperation } from "../operation.ts";
import { readingWorkspaceAsMember } from "../workspace-openings.ts";

export const invitations = defineOperation(
	workspaceContracts["workspaces.invitations"],
	(principal, input) =>
		Effect.gen(function* () {
			const membership = yield* Membership.Service;
			return yield* readingWorkspaceAsMember(principal, input.workspace, membership.invitations);
		}),
);
