import { connectorsContracts } from "@sugabots/contracts/operations/connectors";
import { Effect } from "effect";
import { Connectors } from "../../providers/connectors/connectors.ts";
import { GitHubApps } from "../../providers/connectors/github/github-app.ts";
import { GitHubConnectors } from "../../providers/connectors/github/github-connectors.ts";
import { defineOperation } from "../operation.ts";
import { managingConnector } from "./connector-openings.ts";

export const remove = defineOperation(
	connectorsContracts["connectors.remove"],
	(principal, input) =>
		Effect.flatMap(Connectors.Service, (connectors) =>
			managingConnector(principal, input, (canManage, connector, target) =>
				connectors.remove(canManage, connector, target),
			),
		),
);

export const test = defineOperation(connectorsContracts["connectors.test"], (principal, input) =>
	Effect.flatMap(Connectors.Service, (connectors) =>
		managingConnector(principal, input, (canManage, connector, target) =>
			connectors.test(canManage, connector, target),
		),
	),
);

export const startOAuth = defineOperation(
	connectorsContracts["connectors.startOAuth"],
	(principal, input) =>
		Effect.flatMap(Connectors.Service, (connectors) =>
			managingConnector(principal, input, (canManage, connector, target) =>
				connectors.startSignIn(canManage, connector, target),
			),
		),
);

export const installUrl = defineOperation(
	connectorsContracts["gitHubConnectors.installUrl"],
	(principal, input) =>
		Effect.flatMap(GitHubApps.Service, (gitHubApps) =>
			managingConnector(principal, input, (canManage, connector, target) =>
				Effect.map(gitHubApps.installUrl(canManage, connector, target), (url) => ({ url })),
			),
		),
);

export const reachableRepositories = defineOperation(
	connectorsContracts["gitHubConnectors.reachableRepositories"],
	(principal, input) =>
		Effect.flatMap(GitHubConnectors.Service, (gitHubConnectors) =>
			managingConnector(principal, input, (canManage, connector, target) =>
				gitHubConnectors.reachableRepositories(canManage, connector, target),
			),
		),
);

export const addRepository = defineOperation(
	connectorsContracts["gitHubConnectors.addRepository"],
	(principal, input) =>
		Effect.flatMap(GitHubConnectors.Service, (gitHubConnectors) =>
			managingConnector(principal, input, (canManage, connector, target) =>
				gitHubConnectors.addRepository(canManage, connector, target, input.repository),
			),
		),
);

export const removeRepository = defineOperation(
	connectorsContracts["gitHubConnectors.removeRepository"],
	(principal, input) =>
		Effect.flatMap(GitHubConnectors.Service, (gitHubConnectors) =>
			managingConnector(principal, input, (canManage, connector, target) =>
				gitHubConnectors.removeRepository(canManage, connector, target, input.repository),
			),
		),
);
