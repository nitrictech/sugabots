import { ActionForbidden } from "@sugabots/contracts/errors/proofs";
import { Effect } from "effect";
import type { Principal } from "../principal.ts";
import { defineProof, type Named, type Proof } from "./proof.ts";

/**
 * P is a signed-in server user. Workspace access requires a separate membership check.
 */
export interface SignedInUser<P> extends Proof<"SignedInUser", [P]> {
	readonly principal: Named<P, Principal>;
	readonly userId: string;
	readonly session: string;
}

const SignedInUserProof = defineProof("SignedInUser");

export const proveSignedInUser = <P>(
	principal: Named<P, Principal>,
): Effect.Effect<SignedInUser<P>, ActionForbidden> => {
	const acting = principal.value;
	if (acting._tag !== "UserSession") {
		return Effect.fail(new ActionForbidden({ proof: "SignedInUser" }));
	}
	const proof: SignedInUser<P> = SignedInUserProof.prove([principal], {
		principal,
		userId: acting.userId,
		session: acting.session,
	});
	return Effect.succeed(proof);
};
