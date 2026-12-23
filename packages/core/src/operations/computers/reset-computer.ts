import { computersContracts } from "@sugabots/contracts/operations/computers";
import { Effect } from "effect";
import { ProjectComputerSetup } from "../../computers/project-computer-setup.ts";
import { defineOperation } from "../operation.ts";
import { managingProject } from "../project-openings.ts";

export const resetComputer = defineOperation(
	computersContracts["projectComputer.reset"],
	(principal, input) =>
		Effect.gen(function* () {
			const setup = yield* ProjectComputerSetup.Service;
			return yield* managingProject(principal, input.projectId, (canManage) =>
				setup.reset(canManage),
			);
		}),
);
