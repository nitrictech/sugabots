import { ActionForbidden } from "@sugabots/contracts/errors/proofs";
import { Effect } from "effect";
import type { Principal } from "../principal.ts";
import { defineProof, type Named, type Proof } from "./proof.ts";

/** P is the signed-in member or a bot acting for that member in a direct chat. */
export interface ActsForMember<P> extends Proof<"ActsForMember", [P]> {
	readonly principal: Named<P, Principal>;
	readonly member: string;
}

const ActsForMemberProof = defineProof("ActsForMember");

export const proveActsForMember = <P>(
	principal: Named<P, Principal>,
): Effect.Effect<ActsForMember<P>, ActionForbidden> => {
	const acting = principal.value;
	const member =
		acting._tag === "UserSession"
			? acting.userId
			: acting._tag === "BotForAsker" && acting.bounds.kind === "member"
				? acting.asker
				: undefined;
	if (member === undefined) return Effect.fail(new ActionForbidden({ proof: "ActsForMember" }));
	const proof: ActsForMember<P> = ActsForMemberProof.prove([principal], { principal, member });
	return Effect.succeed(proof);
};
