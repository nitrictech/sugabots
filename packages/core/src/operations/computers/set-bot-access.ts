import { computersContracts } from "@sugabots/contracts/operations/computers";
import { Effect } from "effect";
import { ProjectComputerSetup } from "../../computers/project-computer-setup.ts";
import { defineOperation } from "../operation.ts";
import { managingProject } from "../project-openings.ts";

export const setBotAccess = defineOperation(
	computersContracts["projectComputer.setBotAccess"],
	(principal, input) =>
		Effect.gen(function* () {
			const setup = yield* ProjectComputerSetup.Service;
			return yield* managingProject(principal, input.projectId, (canManage) =>
				setup.setBotAccess(canManage, input.botId, input.granted),
			);
		}),
);
