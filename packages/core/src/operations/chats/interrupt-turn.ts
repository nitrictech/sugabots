import { ResourceHidden } from "@sugabots/contracts/errors/proofs";
import { chatsContracts } from "@sugabots/contracts/operations/chats";
import { Effect } from "effect";
import { AutomationSettlement } from "../../chats/automations/settlement.ts";
import { Turns } from "../../chats/turns/turns.ts";
import { named } from "../../proofs/proof.ts";
import { proveReachesChat } from "../../proofs/reaches-chat.ts";
import { proveSignedInUser } from "../../proofs/signed-in-user.ts";
import { proveCanInterrupt } from "../../proofs/turn-control.ts";
import { underWorkspaceLock } from "../../proofs/workspace-lock.ts";
import { workspaceOfChat } from "../../workspaces/workspace-reference.ts";
import { defineOperation } from "../operation.ts";

/** A member stopping a bot's turn in a chat they reach. */
export const interruptTurn = defineOperation(
	chatsContracts["chats.interruptTurn"],
	(principal, input) =>
		Effect.gen(function* () {
			const workspace = yield* workspaceOfChat(input.chatId);
			if (!workspace) return yield* new ResourceHidden({ resource: "chat" });
			return yield* underWorkspaceLock(principal, workspace, (lock) =>
				named(input.chatId, input.turnId, (chat, turn) =>
					Effect.gen(function* () {
						const signedIn = yield* proveSignedInUser(lock.principal);
						const reach = yield* proveReachesChat(lock.principal, chat);
						const canInterrupt = yield* proveCanInterrupt(signedIn, reach, turn);
						if (canInterrupt.kind === "CanStopRun") {
							return yield* (yield* AutomationSettlement.Service).stop(lock, canInterrupt);
						}
						return yield* (yield* Turns.Service).stopTurns(canInterrupt);
					}),
				),
			);
		}),
);
