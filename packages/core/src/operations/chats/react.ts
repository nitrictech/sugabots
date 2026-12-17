import { chatsContracts } from "@sugabots/contracts/operations/chats";
import { Effect } from "effect";
import { Reactions } from "../../chats/reactions/reactions.ts";
import { named } from "../../proofs/proof.ts";
import { proveReachesMessage } from "../../proofs/reaches-message.ts";
import { proveSignedInUser } from "../../proofs/signed-in-user.ts";
import { defineOperation } from "../operation.ts";

export const react = defineOperation(chatsContracts["chats.react"], (principal, input) =>
	Effect.gen(function* () {
		const reactions = yield* Reactions.Service;
		return yield* named(principal, input.messageId, (principal, message) =>
			Effect.gen(function* () {
				const signedIn = yield* proveSignedInUser(principal);
				// A member who reaches a message's chat takes part in it.
				const reach = yield* proveReachesMessage(principal, message);
				return yield* reactions.add(signedIn, reach, input.emoji);
			}),
		);
	}),
);
