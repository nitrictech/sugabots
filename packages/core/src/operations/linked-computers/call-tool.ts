import { Offline } from "@sugabots/contracts/errors/linked-computers";
import { ResourceHidden } from "@sugabots/contracts/errors/proofs";
import { linkedComputersContracts } from "@sugabots/contracts/operations/linked-computers";
import { Effect } from "effect";
import { LinkedComputerLinks } from "../../linked-computers/linked-computer-links.ts";
import {
	gatewayRequest,
	gatewayToolWritesOrDeletes,
	openGateway,
	recordListing,
	runGatewayTool,
} from "../../linked-computers/tools.ts";
import { proveLinkedComputerToolApproved } from "../../proofs/approved.ts";
import { proveCanUseLinkedComputer } from "../../proofs/can-use-linked-computer.ts";
import { named } from "../../proofs/proof.ts";
import { proveRunsTurn } from "../../proofs/runs-turn.ts";
import { defineOperation } from "../operation.ts";

export const callTool = defineOperation(
	linkedComputersContracts["linkedComputers.callTool"],
	(principal, input, call) =>
		Effect.scoped(
			Effect.gen(function* () {
				const hidden = new ResourceHidden({ resource: "linked computer" });
				if (principal._tag !== "BotForAsker" && principal._tag !== "AutomationRun")
					return yield* hidden;
				return yield* named(
					principal,
					principal.turn,
					input.linkedComputer,
					call,
					input,
					(acting, turn, computer, calling, args) =>
						Effect.gen(function* () {
							const use = yield* proveCanUseLinkedComputer(acting, computer);
							const running = yield* proveRunsTurn(acting, turn);
							if (!use.computer.online) return yield* new Offline();
							const tool = use.computer.tools?.findLast((tool) => tool.name === input.tool);
							if (!tool) return yield* hidden;
							const approve = (writeOrDelete: boolean) =>
								proveLinkedComputerToolApproved(acting, calling, args, computer, writeOrDelete);
							yield* approve(gatewayToolWritesOrDeletes(tool));

							const links = yield* LinkedComputerLinks.Service;
							const session = yield* openGateway(links, use.computer);
							const listing = yield* gatewayRequest(session.list);
							yield* recordListing(computer.value, listing.definitions.tools);
							const current = listing.definitions.tools.findLast(
								(tool) => tool.name === input.tool,
							);
							if (!current) return yield* hidden;
							// Listing can take time. Check the turn and the computer again before sending.
							const latestUse = yield* proveCanUseLinkedComputer(acting, computer);
							if (!latestUse.computer.online) return yield* new Offline();
							const approved = yield* approve(gatewayToolWritesOrDeletes(current));
							return yield* runGatewayTool(running, approved, session, listing);
						}),
				);
			}),
		),
);
