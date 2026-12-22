import { connectorsContracts } from "@sugabots/contracts/operations/connectors";
import { Effect } from "effect";
import { named } from "../../proofs/proof.ts";
import { proveCanSetProjectBotConnector } from "../../proofs/reaches-connector.ts";
import { proveReachesProject } from "../../proofs/reaches-project.ts";
import { Connectors } from "../../providers/connectors/connectors.ts";
import { defineOperation } from "../operation.ts";

export const setOnInProject = defineOperation(
	connectorsContracts["connectors.setOnInProject"],
	(principal, input) =>
		named(principal, input.projectId, input.connectorId, (principal, project, connector) =>
			Effect.gen(function* () {
				const reach = yield* proveReachesProject(principal, project);
				const canSet = yield* proveCanSetProjectBotConnector(reach, input.botId, connector);
				const connectors = yield* Connectors.Service;
				return yield* connectors.setOnInProject(canSet, input);
			}),
		),
);
