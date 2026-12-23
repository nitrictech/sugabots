import { workspaceContracts } from "@sugabots/contracts/operations/workspace";
import { Effect } from "effect";
import { Membership } from "../../workspaces/membership/membership.ts";
import { defineOperation } from "../operation.ts";
import { readingWorkspaceAsMember } from "../workspace-openings.ts";

export const movePin = defineOperation(
	workspaceContracts["workspaces.movePin"],
	(principal, input) =>
		Effect.gen(function* () {
			const membership = yield* Membership.Service;
			return yield* readingWorkspaceAsMember(principal, input.workspace, (member, canRead) =>
				membership.movePin(member, canRead, input.pin, input.before),
			);
		}),
);
