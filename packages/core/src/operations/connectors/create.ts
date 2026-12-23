import { connectorsContracts } from "@sugabots/contracts/operations/connectors";
import { Effect } from "effect";
import { Connectors } from "../../providers/connectors/connectors.ts";
import { defineOperation } from "../operation.ts";
import { managingProject } from "../project-openings.ts";

export const create = defineOperation(
	connectorsContracts["connectors.create"],
	(principal, input) =>
		Effect.gen(function* () {
			const connectors = yield* Connectors.Service;
			return yield* managingProject(principal, input.projectId, (canManage) =>
				connectors.create(canManage, input.connector),
			);
		}),
);
