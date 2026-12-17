import { chatsContracts } from "@sugabots/contracts/operations/chats";
import { Effect } from "effect";
import { Reactions } from "../../chats/reactions/reactions.ts";
import { named } from "../../proofs/proof.ts";
import { proveReachesMessage } from "../../proofs/reaches-message.ts";
import { proveSignedInUser } from "../../proofs/signed-in-user.ts";
import { defineOperation } from "../operation.ts";

export const unreact = defineOperation(chatsContracts["chats.unreact"], (principal, input) =>
	Effect.gen(function* () {
		const reactions = yield* Reactions.Service;
		return yield* named(principal, input.messageId, (principal, message) =>
			Effect.gen(function* () {
				const signedIn = yield* proveSignedInUser(principal);
				const reach = yield* proveReachesMessage(principal, message);
				return yield* reactions.remove(signedIn, reach, input.emoji);
			}),
		);
	}),
);
