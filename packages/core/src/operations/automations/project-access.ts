import { automationsContracts } from "@sugabots/contracts/operations/automations";
import { Effect } from "effect";
import { AutomationStore } from "../../chats/automations/store.ts";
import { Turns } from "../../chats/turns/turns.ts";
import { named } from "../../proofs/proof.ts";
import { proveReachesProjectAutomation } from "../../proofs/reaches-project-automation.ts";
import { proveSignedInUser } from "../../proofs/signed-in-user.ts";
import { readPrivateAccess } from "../../workspaces/projects/direct-chat-access.ts";
import { defineOperation } from "../operation.ts";
import { underProjectsLock } from "../projects/locking.ts";

export const projectAccess = defineOperation(
	automationsContracts["automations.projectAccess"],
	(principal, input) =>
		named(principal, input.projectId, input.automationId, (principal, project, automation) =>
			Effect.gen(function* () {
				const user = yield* proveSignedInUser(principal);
				const { target } = yield* proveReachesProjectAutomation(principal, project, automation);
				const { settings, botChanged } = yield* readPrivateAccess(user, target);
				return { settings: { ...settings, default: "deny" as const }, botChanged };
			}),
		),
);

export const setProjectAccess = defineOperation(
	automationsContracts["automations.setProjectAccess"],
	(principal, input) =>
		underProjectsLock(principal, input.projectId, (lock) =>
			named(input.projectId, input.automationId, (project, automation) =>
				Effect.gen(function* () {
					const user = yield* proveSignedInUser(lock.principal);
					const { target } = yield* proveReachesProjectAutomation(
						lock.principal,
						project,
						automation,
					);
					yield* AutomationStore.saveProjectAccess(lock, user, target, input.settings);
					yield* (yield* Turns.ApprovalWithdrawals.Service).afterAccessChange(lock);
				}),
			),
		),
);
