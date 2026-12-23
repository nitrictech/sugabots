import { automationsContracts } from "@sugabots/contracts/operations/automations";
import { Effect } from "effect";
import { ProjectAutomations } from "../../chats/automations/project-automations.ts";
import type { Principal } from "../../principal.ts";
import { type CanManageProject, proveCanManageProject } from "../../proofs/project-permissions.ts";
import { named } from "../../proofs/proof.ts";
import {
	proveReachesAutomationTrigger,
	type ReachesAutomationTrigger,
} from "../../proofs/reaches-automation-trigger.ts";
import { defineOperation } from "../operation.ts";

function managingTrigger<Success, Failure>(
	principal: Principal,
	input: { readonly projectId: string; readonly automationId: string; readonly triggerId: string },
	body: <P, J, A, T>(
		automations: ProjectAutomations.Interface,
		canManage: CanManageProject<P, J>,
		target: ReachesAutomationTrigger<P, J, A, T>,
	) => Effect.Effect<Success, Failure>,
) {
	return named(
		principal,
		input.projectId,
		input.automationId,
		input.triggerId,
		(principal, project, automation, trigger) =>
			Effect.gen(function* () {
				const automations = yield* ProjectAutomations.Service;
				const { reach, target } = yield* proveReachesAutomationTrigger(
					principal,
					project,
					automation,
					trigger,
				);
				const canManage = yield* proveCanManageProject(reach);
				return yield* body(automations, canManage, target);
			}),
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

export const getSecret = defineOperation(
	automationsContracts["automations.getSecret"],
	(principal, input) =>
		managingTrigger(principal, input, (automations, canManage, target) =>
			automations.currentSecret(canManage, target.trigger, target),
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
