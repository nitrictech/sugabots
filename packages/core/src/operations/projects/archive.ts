import { projectsContracts } from "@sugabots/contracts/operations/projects";
import { Effect } from "effect";
import type { Principal } from "../../principal.ts";
import { proveCanArchiveProject } from "../../proofs/project-permissions.ts";
import { named } from "../../proofs/proof.ts";
import { proveReachesProject } from "../../proofs/reaches-project.ts";
import { ProjectArchive } from "../../workspaces/projects/project-archive.ts";
import { defineOperation } from "../operation.ts";
import { underProjectsLock } from "./locking.ts";

const setArchived = (principal: Principal, projectId: string, archived: boolean) =>
	underProjectsLock(principal, projectId, (lock) =>
		named(projectId, (project) =>
			Effect.gen(function* () {
				const archive = yield* ProjectArchive.Service;
				const reach = yield* proveReachesProject(lock.principal, project);
				return yield* archive.setArchived(yield* proveCanArchiveProject(lock, reach), archived);
			}),
		),
	);

export const archive = defineOperation(projectsContracts["projects.archive"], (principal, input) =>
	setArchived(principal, input.projectId, true),
);

export const unarchive = defineOperation(
	projectsContracts["projects.unarchive"],
	(principal, input) => setArchived(principal, input.projectId, false),
);
