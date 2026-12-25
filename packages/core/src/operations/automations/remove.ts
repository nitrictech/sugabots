import { automationsContracts } from "@sugabots/contracts/operations/automations";
import { Effect } from "effect";
import { ProjectAutomations } from "../../chats/automations/project-automations.ts";
import { proveCanManageAutomations } from "../../proofs/project-permissions.ts";
import { named } from "../../proofs/proof.ts";
import { proveReachesProjectAutomation } from "../../proofs/reaches-project-automation.ts";
import { defineOperation } from "../operation.ts";
import { underProjectsLock } from "../projects/locking.ts";

export const remove = defineOperation(
	automationsContracts["automations.remove"],
	(principal, input) =>
		Effect.gen(function* () {
			const automations = yield* ProjectAutomations.Service;
			// Hold off new turns and approvals until the run cancellations commit.
			return yield* underProjectsLock(principal, input.projectId, (lock) =>
				named(input.projectId, input.automationId, (project, automation) =>
					Effect.gen(function* () {
						const { reach, target } = yield* proveReachesProjectAutomation(
							lock.principal,
							project,
							automation,
						);
						const canManage = yield* proveCanManageAutomations(reach, "settings");
						return yield* automations.remove(lock, canManage, target);
					}),
				),
			);
		}),
);
