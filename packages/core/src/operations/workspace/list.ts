import { workspaceContracts } from "@sugabots/contracts/operations/workspace";
import { Effect } from "effect";
import { named } from "../../proofs/proof.ts";
import { proveSignedInUser } from "../../proofs/signed-in-user.ts";
import { Membership } from "../../workspaces/membership/membership.ts";
import { defineOperation } from "../operation.ts";

export const list = defineOperation(workspaceContracts["workspaces.list"], (principal) =>
	Effect.gen(function* () {
		const membership = yield* Membership.Service;
		return yield* named(principal, (principal) =>
			Effect.flatMap(proveSignedInUser(principal), membership.workspaces),
		);
	}),
);
