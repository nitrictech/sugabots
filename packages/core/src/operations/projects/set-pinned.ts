import { projectsContracts } from "@sugabots/contracts/operations/projects";
import { Effect } from "effect";
import { named } from "../../proofs/proof.ts";
import { proveReachesProject } from "../../proofs/reaches-project.ts";
import { proveSignedInUser } from "../../proofs/signed-in-user.ts";
import { Projects } from "../../workspaces/projects/projects.ts";
import { defineOperation } from "../operation.ts";

export const setPinned = defineOperation(
	projectsContracts["projects.setPinned"],
	(principal, input) =>
		Effect.gen(function* () {
			const projects = yield* Projects.Service;
			return yield* named(principal, input.projectId, (principal, project) =>
				Effect.gen(function* () {
					const member = yield* proveSignedInUser(principal);
					const reach = yield* proveReachesProject(principal, project);
					return yield* projects.setPinned(member, reach, input.pinned);
				}),
			);
		}),
);
