import { ActionForbidden } from "@sugabots/contracts/errors/proofs";
import { Effect } from "effect";
import { takesPartIn } from "./project-permissions.ts";
import { defineProof, type Proof } from "./proof.ts";
import type { ReachesFile } from "./reaches-file.ts";

/**
 * P, a member signed in, may edit the file F's live document: type in it,
 * accept or undo its suggestions and keep images in it. Whoever may take part
 * in the chat F was made in may, viewers included. Bots change a live
 * document only through their file tools, as `CanChangeFile` allows.
 */
export interface CanEditFile<P, F> extends Proof<"CanEditFile", [P, F]> {
	readonly reach: ReachesFile<P, F>;
}

const CanEditFileProof = defineProof("CanEditFile");

export const proveCanEditFile = <P, F>(
	reach: ReachesFile<P, F>,
): Effect.Effect<CanEditFile<P, F>, ActionForbidden> => {
	const member = reach.principal.value._tag === "MemberSession";
	if (!member || !takesPartIn(reach.as, reach.project)) {
		return Effect.fail(new ActionForbidden({ proof: "CanEditFile" }));
	}
	const proof: CanEditFile<P, F> = CanEditFileProof.prove([reach.principal, reach.file], { reach });
	return Effect.succeed(proof);
};
