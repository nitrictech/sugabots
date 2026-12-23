import { computersContracts } from "@sugabots/contracts/operations/computers";
import { Effect } from "effect";
import { ComputerProviderSetup } from "../../computers/computer-provider-setup.ts";
import type { Principal } from "../../principal.ts";
import type { Named } from "../../proofs/proof.ts";
import {
	proveReachesComputerProvider,
	type ReachesComputerProvider,
} from "../../proofs/reaches-computer-provider.ts";
import type { CanManageWorkspace } from "../../proofs/workspace-permissions.ts";
import { defineOperation } from "../operation.ts";
import { managingWorkspace } from "../workspace-openings.ts";

function managingProvider<Success, Failure>(
	principal: Principal,
	input: { readonly workspace: string; readonly providerId: string },
	body: <P, W, V>(
		setup: ComputerProviderSetup.Interface,
		canManage: CanManageWorkspace<P, W>,
		provider: Named<V, string>,
		target: ReachesComputerProvider<P, W, V>,
	) => Effect.Effect<Success, Failure>,
) {
	return Effect.gen(function* () {
		const setup = yield* ComputerProviderSetup.Service;
		return yield* managingWorkspace(
			principal,
			input.workspace,
			input.providerId,
			(canManage, provider) =>
				Effect.flatMap(proveReachesComputerProvider(canManage, provider), (target) =>
					body(setup, canManage, provider, target),
				),
		);
	});
}

export const updateProvider = defineOperation(
	computersContracts["computerProviders.update"],
	(principal, input) =>
		managingProvider(principal, input, (setup, canManage, provider, target) =>
			setup.update(canManage, provider, target, input.changes),
		),
);

export const removeProvider = defineOperation(
	computersContracts["computerProviders.remove"],
	(principal, input) =>
		managingProvider(principal, input, (setup, canManage, provider, target) =>
			setup.remove(canManage, provider, target),
		),
);

export const testProvider = defineOperation(
	computersContracts["computerProviders.test"],
	(principal, input) =>
		managingProvider(principal, input, (setup, canManage, provider, target) =>
			setup.test(canManage, provider, target),
		),
);

export const providerTemplate = defineOperation(
	computersContracts["computerProviders.template"],
	(principal, input) =>
		managingProvider(principal, input, (setup, canManage, provider, target) =>
			setup.template(canManage, provider, target),
		),
);

export const prepareProviderTemplate = defineOperation(
	computersContracts["computerProviders.prepareTemplate"],
	(principal, input) =>
		managingProvider(principal, input, (setup, canManage, provider, target) =>
			setup.prepareTemplate(canManage, provider, target),
		),
);
