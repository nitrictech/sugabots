import { ResourceHidden } from "@sugabots/contracts/errors/proofs";
import { chatsContracts } from "@sugabots/contracts/operations/chats";
import { Effect } from "effect";
import { approvalRule, proveApproved } from "../../proofs/approved.ts";
import { named } from "../../proofs/proof.ts";
import { proveReachesChat } from "../../proofs/reaches-chat.ts";
import { defineOperation } from "../operation.ts";

/**
 * The recorded call is the proposal: the web app shows it to the member, and
 * finds its project and bot with the member's own access, so the bot learns
 * nothing about other projects.
 */
export const proposeProjectRequest = defineOperation(
	chatsContracts["chats.proposeProjectRequest"],
	(principal, input, call) => {
		if (principal._tag !== "BotForAsker" || principal.askedByAutomation)
			return new ResourceHidden({ resource: "chat" });
		return named(principal, principal.chat, call, input, (principal, chat, call, approvedInput) =>
			Effect.gen(function* () {
				const { project } = yield* proveReachesChat(principal, chat);
				if (project.personalMemberId !== principal.value.asker)
					return yield* new ResourceHidden({ resource: "chat" });
				yield* proveApproved(
					principal,
					call,
					approvalRule("chats.proposeProjectRequest"),
					approvedInput,
					chat,
				);
			}),
		);
	},
);
