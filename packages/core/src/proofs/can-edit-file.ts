import { ActionForbidden } from "@sugabots/contracts/errors/proofs";
import { Effect } from "effect";
import { changesIn } from "./project-permissions.ts";
import { defineProof, type Proof } from "./proof.ts";
import { proveReachesFile, type ReachesFile } from "./reaches-file.ts";
import { underWorkspaceLock } from "./workspace-lock.ts";

/**
 * A signed-in member P who may change file F's project can rename, import or
 * delete it and edit its live content. Bots use their file tools under `CanChangeFile`.
 */
export interface CanEditFile<P, F> extends Proof<"CanEditFile", [P, F]> {
	readonly reach: ReachesFile<P, F>;
}

const CanEditFileProof = defineProof("CanEditFile");

export const mayEditFile = <P, F>(reach: ReachesFile<P, F>) =>
	reach.principal.value._tag === "UserSession" && changesIn(reach.as, reach.project);

export const proveCanEditFile = <P, F>(
	reach: ReachesFile<P, F>,
): Effect.Effect<CanEditFile<P, F>, ActionForbidden> => {
	if (!mayEditFile(reach)) {
		return Effect.fail(new ActionForbidden({ proof: "CanEditFile" }));
	}
	const proof: CanEditFile<P, F> = CanEditFileProof.prove([reach.principal, reach.file], { reach });
	return Effect.succeed(proof);
};

/** Recheck after staging content and hold membership through the write. */
export const commitFileEdit = <P, F, A, E, R>(
	reach: ReachesFile<P, F>,
	write: Effect.Effect<A, E, R>,
) =>
	underWorkspaceLock(reach.principal.value, reach.workspace, ({ principal }) =>
		Effect.gen(function* () {
			const current = yield* proveReachesFile(principal, reach.file);
			yield* proveCanEditFile(current);
			return yield* write;
		}),
	);
