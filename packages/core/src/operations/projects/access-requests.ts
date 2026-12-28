import { ProjectLinkNotSent } from "@sugabots/contracts/errors/projects";
import { projectsContracts } from "@sugabots/contracts/operations/projects";
import { Effect } from "effect";
import { Email } from "../../email/email.ts";
import type { Principal } from "../../principal.ts";
import { proveCanChangeProjectMembers } from "../../proofs/project-permissions.ts";
import { named } from "../../proofs/proof.ts";
import { proveReachesProject, type ReachesProject } from "../../proofs/reaches-project.ts";
import { proveSignedInUser, type SignedInUser } from "../../proofs/signed-in-user.ts";
import type { HoldsWorkspaceLock } from "../../proofs/workspace-lock.ts";
import { Projects } from "../../workspaces/projects/projects.ts";
import { defineOperation } from "../operation.ts";
import { underProjectsLock } from "./locking.ts";

const withProjectMember = <A, E, R>(
	principal: Principal,
	projectId: string,
	use: <P, W, J>(
		projects: Projects.Interface,
		lock: HoldsWorkspaceLock<P, W>,
		member: SignedInUser<P>,
		reach: ReachesProject<P, J>,
	) => Effect.Effect<A, E, R>,
) =>
	underProjectsLock(principal, projectId, (lock) =>
		named(projectId, (project) =>
			Effect.gen(function* () {
				const member = yield* proveSignedInUser(lock.principal);
				const reach = yield* proveReachesProject(lock.principal, project);
				return yield* use(yield* Projects.Service, lock, member, reach);
			}),
		),
	);

export const requestAccess = defineOperation(
	projectsContracts["projects.requestAccess"],
	(principal, input) =>
		withProjectMember(principal, input.projectId, (projects, lock, member, reach) =>
			projects.requestAccess(lock, member, reach, input.target),
		),
);

export const decideAccessRequest = defineOperation(
	projectsContracts["projects.decideAccessRequest"],
	(principal, input) =>
		withProjectMember(principal, input.projectId, (projects, lock, member, reach) =>
			Effect.gen(function* () {
				const canManage = yield* proveCanChangeProjectMembers(lock, reach);
				return yield* projects.decideAccessRequest(
					member,
					canManage,
					input.requestId,
					input.decision,
				);
			}),
		),
);

export const sendListing = defineOperation(
	projectsContracts["projects.sendListing"],
	(principal, input) =>
		Effect.gen(function* () {
			const email = yield* Email.Service;
			const message = yield* withProjectMember(
				principal,
				input.projectId,
				(projects, lock, member, reach) =>
					projects.listingEmail(lock, member, reach, input.memberId),
			);
			yield* email.send(message).pipe(Effect.mapError(() => new ProjectLinkNotSent()));
		}),
);
