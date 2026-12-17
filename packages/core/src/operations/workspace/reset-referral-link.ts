import { workspaceContracts } from "@sugabots/contracts/operations/workspace";
import { Effect } from "effect";
import { Accounts } from "../../accounts/accounts.ts";
import { named } from "../../proofs/proof.ts";
import { proveSignedInUser } from "../../proofs/signed-in-user.ts";
import { defineOperation } from "../operation.ts";

export const resetReferralLink = defineOperation(
	workspaceContracts["referrals.resetLink"],
	(principal) =>
		Effect.gen(function* () {
			const accounts = yield* Accounts.Service;
			return yield* named(principal, (principal) =>
				Effect.flatMap(proveSignedInUser(principal), (signedIn) =>
					Effect.map(accounts.resetReferralLink(signedIn), (url) => ({ url })),
				),
			);
		}),
);
