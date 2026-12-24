import { ResourceHidden } from "@sugabots/contracts/errors/proofs";
import { automationsContracts } from "@sugabots/contracts/operations/automations";
import { Effect } from "effect";
import { ProjectAutomations } from "../../chats/automations/project-automations.ts";
import type { Principal } from "../../principal.ts";
import {
	type CanManageAutomations,
	proveCanManageAutomations,
} from "../../proofs/project-permissions.ts";
import { named } from "../../proofs/proof.ts";
import {
	proveReachesAutomationTrigger,
	type ReachesAutomationTrigger,
} from "../../proofs/reaches-automation-trigger.ts";
import { defineOperation } from "../operation.ts";
import { underProjectsLock } from "../projects/locking.ts";

function managingTrigger<Success, Failure>(
	principal: Principal,
	input: { readonly projectId: string; readonly automationId: string; readonly triggerId: string },
	body: <P, J, A, T>(
		automations: ProjectAutomations.Interface,
		canManage: CanManageAutomations<P, J>,
		target: ReachesAutomationTrigger<P, J, A, T>,
	) => Effect.Effect<Success, Failure>,
) {
	return underProjectsLock(principal, input.projectId, (lock) =>
		named(input.projectId, input.automationId, input.triggerId, (project, automation, trigger) =>
			Effect.gen(function* () {
				const automations = yield* ProjectAutomations.Service;
				const { reach, target } = yield* proveReachesAutomationTrigger(
					lock.principal,
					project,
					automation,
					trigger,
				);
				const canManage = yield* proveCanManageAutomations(reach, "settings");
				return yield* body(automations, canManage, target);
			}),
		),
	).pipe(
		Effect.catchTag("ResourceHidden", () =>
			Effect.fail(new ResourceHidden({ resource: "automation trigger" })),
		),
	);
}

export const updateTrigger = defineOperation(
	automationsContracts["automations.updateTrigger"],
	(principal, input) =>
		managingTrigger(principal, input, (automations, canManage, target) =>
			automations.updateTrigger(canManage, target.trigger, target, input.trigger),
		),
);

export const removeTrigger = defineOperation(
	automationsContracts["automations.removeTrigger"],
	(principal, input) =>
		managingTrigger(principal, input, (automations, canManage, target) =>
			automations.removeTrigger(canManage, target.trigger, target),
		),
);

export const rotateSecret = defineOperation(
	automationsContracts["automations.rotateSecret"],
	(principal, input) =>
		managingTrigger(principal, input, (automations, canManage, target) =>
			Effect.map(
				automations.replaceSecret(canManage, target.trigger, target, input.secret),
				(secret) => ({ secret }),
			),
		),
);
