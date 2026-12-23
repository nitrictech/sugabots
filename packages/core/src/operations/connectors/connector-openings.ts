import { Effect } from "effect";
import type { Principal } from "../../principal.ts";
import { type CanManageProject, proveCanManageProject } from "../../proofs/project-permissions.ts";
import { type Named, named } from "../../proofs/proof.ts";
import { proveReachesConnector, type ReachesConnector } from "../../proofs/reaches-connector.ts";

/**
 * Proves the principal reaches the project's connector and may manage the
 * project, and runs `body` with both proofs and the named connector.
 */
export function managingConnector<Success, Failure, Services>(
	principal: Principal,
	input: { readonly projectId: string; readonly connectorId: string },
	body: <P, J, K>(
		canManage: CanManageProject<P, J>,
		connector: Named<K, string>,
		target: ReachesConnector<P, J, K>,
	) => Effect.Effect<Success, Failure, Services>,
) {
	return named(principal, input.projectId, input.connectorId, (principal, project, connector) =>
		Effect.gen(function* () {
			const { reach, target } = yield* proveReachesConnector(principal, project, connector);
			return yield* body(yield* proveCanManageProject(reach), connector, target);
		}),
	);
}
