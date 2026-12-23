import { connectorsContracts } from "@sugabots/contracts/operations/connectors";
import { Effect } from "effect";
import { Connectors } from "../../providers/connectors/connectors.ts";
import { defineOperation } from "../operation.ts";
import { managingConnector } from "./connector-openings.ts";

export const startOAuth = defineOperation(
	connectorsContracts["connectors.startOAuth"],
	(principal, input) =>
		Effect.gen(function* () {
			const connectors = yield* Connectors.Service;
			return yield* managingConnector(principal, input, (canManage, connector, target) =>
				connectors.startSignIn(canManage, connector, target),
			);
		}),
);
