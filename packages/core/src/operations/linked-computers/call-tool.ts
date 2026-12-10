import { ResourceHidden } from "@sugabots/contracts/errors/proofs";
import { linkedComputersContracts } from "@sugabots/contracts/operations/linked-computers";
import { Effect } from "effect";
import { LinkedComputerTools } from "../../linked-computers/tools.ts";
import { named } from "../../proofs/proof.ts";
import { proveRunsTurn } from "../../proofs/runs-turn.ts";
import { defineOperation } from "../operation.ts";

export const callTool = defineOperation(
	linkedComputersContracts["linkedComputers.callTool"],
	(principal, input, call) =>
		Effect.gen(function* () {
			if (principal._tag !== "BotForAsker" && principal._tag !== "AutomationRun")
				return yield* new ResourceHidden({ resource: "linked computer" });
			const tools = yield* LinkedComputerTools.Service;
			return yield* named(
				principal,
				principal.turn,
				input.linkedComputer,
				call,
				input,
				(acting, turn, computer, calling, args) =>
					Effect.gen(function* () {
						const running = yield* proveRunsTurn(acting, turn);
						return yield* tools.call(running, acting, calling, args, computer);
					}),
			);
		}),
);
