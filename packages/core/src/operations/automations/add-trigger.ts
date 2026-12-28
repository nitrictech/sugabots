import { automationsContracts } from "@sugabots/contracts/operations/automations";
import { Effect } from "effect";
import { ProjectAutomations } from "../../chats/automations/project-automations.ts";
import { proveCanManageAutomations } from "../../proofs/project-permissions.ts";
import { named } from "../../proofs/proof.ts";
import {
	hideProjectLockFailure,
	proveReachesProjectAutomation,
} from "../../proofs/reaches-project-automation.ts";
import { defineOperation } from "../operation.ts";
import { underProjectsLock } from "../projects/locking.ts";

export const addTrigger = defineOperation(
	automationsContracts["automations.addTrigger"],
	(principal, input) =>
		underProjectsLock(principal, input.projectId, (lock) =>
			named(input.projectId, input.automationId, (project, automation) =>
				Effect.gen(function* () {
					const automations = yield* ProjectAutomations.Service;
					const { reach, target } = yield* proveReachesProjectAutomation(
						lock.principal,
						project,
						automation,
					);
					const canManage = yield* proveCanManageAutomations(reach, "settings");
					return yield* automations.addTrigger(canManage, automation, target, input.trigger);
				}),
			),
		).pipe(Effect.catchTag("ResourceHidden", hideProjectLockFailure("automation"))),
);
