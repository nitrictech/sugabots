import { workspaceContracts } from "@sugabots/contracts/operations/workspace";
import { Effect } from "effect";
import { named } from "../../proofs/proof.ts";
import { proveSignedInUser } from "../../proofs/signed-in-user.ts";
import { Membership } from "../../workspaces/membership/membership.ts";
import { defineOperation } from "../operation.ts";

/** A user can change their name even before joining a workspace. */
export const rename = defineOperation(workspaceContracts["system.rename"], (principal, input) =>
	Effect.gen(function* () {
		const membership = yield* Membership.Service;
		return yield* named(principal, (principal) =>
			Effect.flatMap(proveSignedInUser(principal), (signedIn) =>
				membership.rename(signedIn, input.name),
			),
		);
	}),
);
