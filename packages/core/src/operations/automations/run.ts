import { automationsContracts } from "@sugabots/contracts/operations/automations";
import { Effect } from "effect";
import { ProjectAutomations } from "../../chats/automations/project-automations.ts";
import { proveCanRunAutomations } from "../../proofs/project-permissions.ts";
import { named } from "../../proofs/proof.ts";
import {
	hideProjectLockFailure,
	proveReachesProjectAutomation,
} from "../../proofs/reaches-project-automation.ts";
import { defineOperation } from "../operation.ts";
import { underProjectsLock } from "../projects/locking.ts";

export const run = defineOperation(automationsContracts["automations.run"], (principal, input) =>
	Effect.gen(function* () {
		const automations = yield* ProjectAutomations.Service;
		return yield* underProjectsLock(principal, input.projectId, (lock) =>
			named(input.projectId, input.automationId, (project, automation) =>
				Effect.gen(function* () {
					const { reach, target } = yield* proveReachesProjectAutomation(
						lock.principal,
						project,
						automation,
					);
					const canRun = yield* proveCanRunAutomations(reach);
					return yield* automations.run(canRun, automation, target, input.requestId);
				}),
			),
		).pipe(Effect.catchTag("ResourceHidden", hideProjectLockFailure("automation")));
	}),
);
