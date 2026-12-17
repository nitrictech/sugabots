import { projectsContracts } from "@sugabots/contracts/operations/projects";
import { Effect } from "effect";
import { proveCanChangeProjectSettings } from "../../proofs/project-permissions.ts";
import { named } from "../../proofs/proof.ts";
import { proveReachesProject } from "../../proofs/reaches-project.ts";
import { Projects } from "../../workspaces/projects/projects.ts";
import { defineOperation } from "../operation.ts";
import { underProjectsLock } from "./locking.ts";

/** Choosing a listed bot changes settings without granting any new access. */
export const update = defineOperation(projectsContracts["projects.update"], (principal, input) =>
	Effect.gen(function* () {
		const projects = yield* Projects.Service;
		return yield* underProjectsLock(principal, input.projectId, (lock) =>
			named(input.projectId, (project) =>
				Effect.gen(function* () {
					const canChange = yield* proveCanChangeProjectSettings(
						lock,
						yield* proveReachesProject(lock.principal, project),
					);
					return yield* projects.update(canChange, input.changes);
				}),
			),
		);
	}),
);
