import { Offline } from "@sugabots/contracts/errors/linked-computers";
import { ResourceHidden } from "@sugabots/contracts/errors/proofs";
import { linkedComputersContracts } from "@sugabots/contracts/operations/linked-computers";
import { Clock, Effect } from "effect";
import { LinkedComputerLinks } from "../../linked-computers/linked-computer-links.ts";
import {
	gatewayToolWritesOrDeletes,
	listingIsFresh,
	openGateway,
	refreshGatewayListing,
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
							const findTool = (tools: typeof use.computer.tools) =>
								tools?.findLast((tool) => tool.name === input.tool);
							const cached = findTool(use.computer.tools);
							const approve = (writeOrDelete: boolean) =>
								proveLinkedComputerToolApproved(acting, calling, args, computer, writeOrDelete);
							if (cached) yield* approve(gatewayToolWritesOrDeletes(cached));
							else if (calling.value.kind === "approvalCheck") return yield* hidden;

							const links = yield* LinkedComputerLinks.Service;
							const session = yield* openGateway(links, use);
							// Another turn may have refreshed the listing while the session opened.
							const latest = yield* proveCanUseLinkedComputer(acting, computer);
							if (!latest.computer.online) return yield* new Offline();
							let tool = findTool(latest.computer.tools);
							if (!tool || !listingIsFresh(latest.computer, yield* Clock.currentTimeMillis)) {
								yield* refreshGatewayListing(latest, session);
								const refreshed = yield* proveCanUseLinkedComputer(acting, computer);
								if (!refreshed.computer.online) return yield* new Offline();
								tool = findTool(refreshed.computer.tools);
							}
							if (!tool) return yield* hidden;
							const approved = yield* approve(gatewayToolWritesOrDeletes(tool));
							return yield* runGatewayTool(running, approved, session, tool);
						}),
				);
			}),
		),
);
