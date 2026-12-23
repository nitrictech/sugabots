import { connectorsContracts } from "@sugabots/contracts/operations/connectors";
import { Effect } from "effect";
import { Connectors } from "../../providers/connectors/connectors.ts";
import { defineOperation } from "../operation.ts";
import { managingProject } from "../project-openings.ts";

export const connectBuiltIn = defineOperation(
	connectorsContracts["connectors.connectBuiltIn"],
	(principal, input) =>
		Effect.gen(function* () {
			const connectors = yield* Connectors.Service;
			const { projectId, ...server } = input;
			return yield* managingProject(principal, projectId, (canManage) =>
				connectors.connectBuiltIn(canManage, server),
			);
		}),
);
