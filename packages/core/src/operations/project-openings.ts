import { Effect } from "effect";
import type { Principal } from "../principal.ts";
import { type CanManageProject, proveCanManageProject } from "../proofs/project-permissions.ts";
import { named } from "../proofs/proof.ts";
import { proveReachesProject } from "../proofs/reaches-project.ts";

/** Proves the principal may manage the project, and runs `body` with the proof. */
export function managingProject<Success, Failure, Services>(
	principal: Principal,
	projectId: string,
	body: <P, J>(canManage: CanManageProject<P, J>) => Effect.Effect<Success, Failure, Services>,
) {
	return named(principal, projectId, (principal, project) =>
		Effect.gen(function* () {
			const reach = yield* proveReachesProject(principal, project);
			return yield* body(yield* proveCanManageProject(reach));
		}),
	);
}
