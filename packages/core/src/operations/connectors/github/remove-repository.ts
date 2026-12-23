import { connectorsContracts } from "@sugabots/contracts/operations/connectors";
import { Effect } from "effect";
import { GitHubConnectors } from "../../../providers/connectors/github/github-connectors.ts";
import { defineOperation } from "../../operation.ts";
import { managingConnector } from "../connector-openings.ts";

export const removeRepository = defineOperation(
	connectorsContracts["gitHubConnectors.removeRepository"],
	(principal, input) =>
		Effect.gen(function* () {
			const gitHubConnectors = yield* GitHubConnectors.Service;
			return yield* managingConnector(principal, input, (canManage, connector, target) =>
				gitHubConnectors.removeRepository(canManage, connector, target, input.repository),
			);
		}),
);
