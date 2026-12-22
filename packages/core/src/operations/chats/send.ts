import { chatsContracts } from "@sugabots/contracts/operations/chats";
import { Clock, Effect } from "effect";
import { Chats } from "../../chats/chats/chats.ts";
import { proveCanTakePart } from "../../proofs/project-permissions.ts";
import { named } from "../../proofs/proof.ts";
import { proveReachesChat } from "../../proofs/reaches-chat.ts";
import { proveSignedInUser } from "../../proofs/signed-in-user.ts";
import { defineOperation } from "../operation.ts";

export const send = defineOperation(chatsContracts["chats.send"], (principal, input) =>
	Effect.gen(function* () {
		// A post waiting to enter SQLite must not address a new holder of a handle.
		const sentAt = yield* Clock.currentTimeMillis;
		const chats = yield* Chats.Service;
		return yield* named(principal, input.chatId, (principal, chat) =>
			Effect.gen(function* () {
				const signedIn = yield* proveSignedInUser(principal);
				const canTakePart = yield* proveCanTakePart(yield* proveReachesChat(principal, chat));
				return yield* chats.post(signedIn, canTakePart, {
					retryKey: input.retryKey,
					sentAt,
					timeZone: input.timeZone,
					content: input.message,
					attachments: input.attachments,
					replyTo: input.replyTo,
				});
			}),
		);
	}),
);
