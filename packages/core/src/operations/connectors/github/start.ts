import { connectorsContracts } from "@sugabots/contracts/operations/connectors";
import { Effect } from "effect";
import { GitHubApps } from "../../../providers/connectors/github/github-app.ts";
import { defineOperation } from "../../operation.ts";
import { managingProject } from "../../project-openings.ts";

export const start = defineOperation(
	connectorsContracts["gitHubConnectors.start"],
	(principal, input) =>
		Effect.gen(function* () {
			const gitHubApps = yield* GitHubApps.Service;
			return yield* managingProject(principal, input.projectId, (canManage) =>
				gitHubApps.start(canManage, input.organization),
			);
		}),
);
