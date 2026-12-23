import { providersContracts } from "@sugabots/contracts/operations/providers";
import { Effect } from "effect";
import type { Principal } from "../../../principal.ts";
import {
	proveReachesModelProvider,
	type ReachesModelProvider,
} from "../../../proofs/reaches-model-provider.ts";
import { ModelProviders } from "../../../providers/model-providers/model-providers.ts";
import { defineOperation } from "../../operation.ts";
import { managingWorkspace } from "../../workspace-openings.ts";

function managingModelProvider<Success, Failure>(
	principal: Principal,
	input: { readonly workspace: string; readonly providerId: string },
	body: <P, W, V>(
		providers: ModelProviders.Interface,
		reach: ReachesModelProvider<P, W, V>,
	) => Effect.Effect<Success, Failure>,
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

export const switchOff = defineOperation(
	providersContracts["modelProviders.switchOff"],
	(principal, { workspace, providerId, ...moves }) =>
		managingModelProvider(principal, { workspace, providerId }, (providers, reach) =>
			providers.switchOff(reach, moves),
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
