import { providersContracts } from "@sugabots/contracts/operations/providers";
import { Effect } from "effect";
import { Turns } from "../../../chats/turns/turns.ts";
import type { Principal } from "../../../principal.ts";
import { named } from "../../../proofs/proof.ts";
import {
	proveReachesModelProvider,
	proveReachesProviderModel,
	type ReachesModelProvider,
} from "../../../proofs/reaches-model-provider.ts";
import { underWorkspaceLock } from "../../../proofs/workspace-lock.ts";
import { ModelProviders } from "../../../providers/model-providers/model-providers.ts";
import { workspaceIdOf } from "../../../workspaces/workspace-reference.ts";
import { defineOperation } from "../../operation.ts";
import { managingWorkspace } from "../../workspace-openings.ts";

function managingModelProvider<Success, Failure, Services>(
	principal: Principal,
	input: { readonly workspace: string; readonly providerId: string },
	body: <P, W, V>(
		providers: ModelProviders.Interface,
		reach: ReachesModelProvider<P, W, V>,
	) => Effect.Effect<Success, Failure, Services>,
) {
	return Effect.gen(function* () {
		const providers = yield* ModelProviders.Service;
		return yield* managingWorkspace(
			principal,
			input.workspace,
			input.providerId,
			(canManage, provider) =>
				Effect.flatMap(proveReachesModelProvider(canManage, provider), (reach) =>
					body(providers, reach),
				),
		);
	});
}

export const update = defineOperation(
	providersContracts["modelProviders.update"],
	(principal, input) =>
		managingModelProvider(principal, input, (providers, reach) =>
			providers.update(reach, input.changes),
		),
);

// Switching off a provider or a single model can change the model of many Shared bots.
// Stop affected turns in the same transaction as the move.
function switchingOff<E, R>(
	principal: Principal,
	input: { workspace: string; providerId: string },
	change: <P, W, V>(
		providers: ModelProviders.Interface,
		reach: ReachesModelProvider<P, W, V>,
	) => Effect.Effect<void, E, R>,
) {
	return Effect.gen(function* () {
		const workspace = yield* workspaceIdOf(input.workspace);
		return yield* underWorkspaceLock(principal, workspace, (lock) =>
			Effect.gen(function* () {
				yield* managingModelProvider(
					principal,
					{ workspace, providerId: input.providerId },
					change,
				);
				yield* (yield* Turns.ApprovalWithdrawals.Service).afterAccessChange(lock);
			}),
		);
	});
}

export const switchOff = defineOperation(
	providersContracts["modelProviders.switchOff"],
	(principal, input) =>
		switchingOff(principal, input, (providers, reach) => providers.switchOff(reach, input)),
);

export const switchOffModel = defineOperation(
	providersContracts["modelProviders.switchOffModel"],
	(principal, input) =>
		switchingOff(principal, input, (providers, reach) =>
			named(input.modelId, (model) =>
				Effect.flatMap(proveReachesProviderModel(reach, model), (target) =>
					providers.switchOffModel(target, input),
				),
			),
		),
);

export const test = defineOperation(providersContracts["modelProviders.test"], (principal, input) =>
	managingModelProvider(principal, input, (providers, reach) => providers.test(reach)),
);

export const startSignIn = defineOperation(
	providersContracts["modelProviders.startSignIn"],
	(principal, input) =>
		managingModelProvider(principal, input, (providers, reach) => providers.startSignIn(reach)),
);

export const signOut = defineOperation(
	providersContracts["modelProviders.signOut"],
	(principal, input) =>
		managingModelProvider(principal, input, (providers, reach) => providers.signOut(reach)),
);

export const addModel = defineOperation(
	providersContracts["modelProviders.addModel"],
	(principal, input) =>
		managingModelProvider(principal, input, (providers, reach) =>
			providers.addModel(reach, input.model),
		),
);
