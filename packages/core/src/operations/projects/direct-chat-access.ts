import { projectsContracts } from "@sugabots/contracts/operations/projects";
import { Effect } from "effect";
import { Turns } from "../../chats/turns/turns.ts";
import { named } from "../../proofs/proof.ts";
import { proveReachesProject } from "../../proofs/reaches-project.ts";
import { proveSignedInUser } from "../../proofs/signed-in-user.ts";
import {
	readDirectChatAccess,
	saveDirectChatAccess,
} from "../../workspaces/projects/direct-chat-access.ts";
import { defineOperation } from "../operation.ts";
import { underProjectsLock } from "./locking.ts";

export const directChatAccess = defineOperation(
	projectsContracts["projects.directChatAccess"],
	(principal, input) =>
		named(principal, input.projectId, (principal, project) =>
			Effect.gen(function* () {
				const user = yield* proveSignedInUser(principal);
				return yield* readDirectChatAccess(user, yield* proveReachesProject(principal, project));
			}),
		),
);

export const setDirectChatAccess = defineOperation(
	projectsContracts["projects.setDirectChatAccess"],
	(principal, input) =>
		underProjectsLock(principal, input.projectId, (lock) =>
			named(input.projectId, (project) =>
				Effect.gen(function* () {
					const user = yield* proveSignedInUser(lock.principal);
					const reach = yield* proveReachesProject(lock.principal, project);
					yield* saveDirectChatAccess(lock, user, reach, input.settings);
					yield* (yield* Turns.ApprovalWithdrawals.Service).afterAccessChange(lock);
				}),
			),
		),
);
