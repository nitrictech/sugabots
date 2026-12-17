import { chatsContracts } from "@sugabots/contracts/operations/chats";
import { Effect } from "effect";
import { Chats } from "../../chats/chats/chats.ts";
import { named } from "../../proofs/proof.ts";
import { proveReachesChat } from "../../proofs/reaches-chat.ts";
import { proveSignedInUser } from "../../proofs/signed-in-user.ts";
import { defineOperation } from "../operation.ts";

export const markRead = defineOperation(chatsContracts["chats.markRead"], (principal, input) =>
	Effect.gen(function* () {
		const chats = yield* Chats.Service;
		return yield* named(principal, input.chatId, (principal, chat) =>
			Effect.gen(function* () {
				const signedIn = yield* proveSignedInUser(principal);
				return yield* chats.markRead(signedIn, yield* proveReachesChat(principal, chat));
			}),
		);
	}),
);
