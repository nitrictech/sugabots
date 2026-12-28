import { automationsContracts } from "@sugabots/contracts/operations/automations";
import { Effect } from "effect";
import { ProjectAutomations } from "../../chats/automations/project-automations.ts";
import { proveCanManageAutomations } from "../../proofs/project-permissions.ts";
import { named } from "../../proofs/proof.ts";
import { proveReachesProject } from "../../proofs/reaches-project.ts";
import { hideProjectLockFailure } from "../../proofs/reaches-project-automation.ts";
import { proveSignedInUser } from "../../proofs/signed-in-user.ts";
import { defineOperation } from "../operation.ts";
import { underProjectsLock } from "../projects/locking.ts";

export const create = defineOperation(
	automationsContracts["automations.create"],
	(principal, input) =>
		Effect.gen(function* () {
			const automations = yield* ProjectAutomations.Service;
			const { projectId, ...automation } = input;
			return yield* underProjectsLock(principal, projectId, (lock) =>
				named(projectId, (project) =>
					Effect.gen(function* () {
						const canManage = yield* proveCanManageAutomations(
							yield* proveReachesProject(lock.principal, project),
							"settings",
						);
						const member = yield* proveSignedInUser(lock.principal);
						return yield* automations.create(canManage, member, automation);
					}),
				),
			).pipe(Effect.catchTag("ResourceHidden", hideProjectLockFailure("project")));
		}),
);
