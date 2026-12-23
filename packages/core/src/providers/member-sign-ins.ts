export * as MemberSignIns from "./member-sign-ins.ts";

import { Context, Effect, Layer } from "effect";
import { serviceOperations, type Transaction } from "../database/database.ts";
import { processLayer, Tier } from "../tiers.ts";
import { ConnectorStore } from "./connectors/connector-store.ts";
import { GitHubUninstalls } from "./connectors/github/uninstalls.ts";
import { signOutModelProviders } from "./model-providers/model-provider-store.ts";

interface DepartingMember {
	readonly workspaceId: string;
	readonly memberId: string;
}

/**
 * What in a workspace signs in as one member: the OAuth sign-ins they made for
 * its connectors, their subscription sign-ins for its model providers, and
 * the GitHub apps they installed on their own GitHub account. Each is theirs
 * alone, so none outlasts their place in the workspace. A key someone entered
 * isn't theirs alone, so it stays.
 */
export interface Interface {
	/**
	 * For a member going from the workspace, under its membership lock in the
	 * transaction that takes their membership away. Signs out their model
	 * subscriptions and connectors, and forgets
	 * the GitHub apps they installed on their own GitHub account, so each
	 * project must install its app again.
	 * Each installation is queued for the scheduler to uninstall after the
	 * enclosing transaction commits.
	 */
	readonly forget: (departing: DepartingMember) => Effect.Effect<void, never, Transaction>;
}

export class Service extends Context.Service<Service, Interface>()("@sugabots/core/MemberSignIns") {
	declare readonly [Tier]: "process";
}

export const make = Effect.gen(function* () {
	const operation = yield* serviceOperations<Interface>("MemberSignIns");
	const connectors = yield* ConnectorStore.Service;
	const uninstalls = yield* GitHubUninstalls.Service;

	return Service.of({
		forget: ({ workspaceId, memberId }) =>
			operation(
				"forget",
				Effect.gen(function* () {
					yield* signOutModelProviders(workspaceId, memberId);
					yield* connectors.signOutSignedInBy(workspaceId, memberId);
					const installations = yield* connectors.forgetGitHubInstallationsBy(
						workspaceId,
						memberId,
					);
					yield* uninstalls.enqueue(workspaceId, installations);
				}),
			),
	});
});

export const layerNoDeps = processLayer(Layer.effect(Service, make));

export const layer = layerNoDeps.pipe(
	Layer.provide([ConnectorStore.layer, GitHubUninstalls.layer]),
);
