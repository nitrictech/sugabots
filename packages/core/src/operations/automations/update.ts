import type { AutomationUpdate } from "@sugabots/contracts";
import { automationsContracts } from "@sugabots/contracts/operations/automations";
import { Effect } from "effect";
import { ProjectAutomations } from "../../chats/automations/project-automations.ts";
import { proveCanRestrictBotsProject } from "../../proofs/can-restrict-bot.ts";
import { proveCanManageAutomations } from "../../proofs/project-permissions.ts";
import { named } from "../../proofs/proof.ts";
import {
	hideProjectLockFailure,
	proveReachesProjectAutomation,
	proveRestrictableAutomation,
} from "../../proofs/reaches-project-automation.ts";
import { proveSignedInUser } from "../../proofs/signed-in-user.ts";
import { defineOperation } from "../operation.ts";
import { underProjectsLock } from "../projects/locking.ts";

export const update = defineOperation(
	automationsContracts["automations.update"],
	(principal, input) =>
		Effect.gen(function* () {
			const automations = yield* ProjectAutomations.Service;
			const { changes } = input;
			return yield* underProjectsLock(principal, input.projectId, (lock) =>
				named(input.projectId, input.automationId, (project, automation) =>
					Effect.gen(function* () {
						const { reach, target } = yield* proveReachesProjectAutomation(
							lock.principal,
							project,
							automation,
						);
						const canManage = yield* proveCanManageAutomations(reach, "settings");
						const member = yield* proveSignedInUser(lock.principal);
						return yield* automations.update(canManage, automation, target, member, changes);
					}).pipe(
						// An admin restricting a bot they can't talk to may only switch its automations off.
						Effect.catchTag("ResourceHidden", (hidden) => {
							if (!onlySwitchesOff(changes)) return Effect.fail(hidden);
							return Effect.gen(function* () {
								const canRestrict = yield* proveCanRestrictBotsProject(lock.principal, project);
								const target = yield* proveRestrictableAutomation(canRestrict, automation);
								return yield* automations.switchOff(canRestrict, automation, target);
							}).pipe(Effect.mapError(() => hidden));
						}),
					),
				),
			).pipe(Effect.catchTag("ResourceHidden", hideProjectLockFailure("automation")));
		}),
);

/** Whether `changes` only pause the automation. */
function onlySwitchesOff(changes: AutomationUpdate): boolean {
	return (
		changes.state === "paused" &&
		changes.name === undefined &&
		changes.instructions === undefined &&
		changes.targetBotId === undefined
	);
}
