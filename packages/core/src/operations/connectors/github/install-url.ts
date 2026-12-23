import { connectorsContracts } from "@sugabots/contracts/operations/connectors";
import { Effect } from "effect";
import { GitHubApps } from "../../../providers/connectors/github/github-app.ts";
import { defineOperation } from "../../operation.ts";
import { managingConnector } from "../connector-openings.ts";

export const installUrl = defineOperation(
	connectorsContracts["gitHubConnectors.installUrl"],
	(principal, input) =>
		Effect.gen(function* () {
			const gitHubApps = yield* GitHubApps.Service;
			const url = yield* managingConnector(principal, input, (canManage, connector, target) =>
				gitHubApps.installUrl(canManage, connector, target),
			);
			return { url };
		}),
);
