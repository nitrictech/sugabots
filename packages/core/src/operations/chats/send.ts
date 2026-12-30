import { chatsContracts } from "@sugabots/contracts/operations/chats";
import { Effect } from "effect";
import { Chats } from "../../chats/chats/chats.ts";
import { proveCanTakePart } from "../../proofs/project-permissions.ts";
import { named } from "../../proofs/proof.ts";
import { proveReachesChat } from "../../proofs/reaches-chat.ts";
import { proveSignedInUser } from "../../proofs/signed-in-user.ts";
import { defineOperation } from "../operation.ts";

export const changeQueuedMessage = defineOperation(
	chatsContracts["chats.changeQueuedMessage"],
	(principal, input) =>
		Effect.gen(function* () {
			const chats = yield* Chats.Service;
			return yield* named(principal, input.chatId, (principal, chat) =>
				Effect.gen(function* () {
					const signedIn = yield* proveSignedInUser(principal);
					const canTakePart = yield* proveCanTakePart(yield* proveReachesChat(principal, chat));
					return yield* chats.changeQueuedMessage(
						signedIn,
						canTakePart,
						input.messageId,
						input.change,
					);
				}),
			);
		}),
);

export const send = defineOperation(chatsContracts["chats.send"], (principal, input) =>
	Effect.gen(function* () {
		const chats = yield* Chats.Service;
		return yield* named(principal, input.chatId, (principal, chat) =>
			Effect.gen(function* () {
				const signedIn = yield* proveSignedInUser(principal);
				const canTakePart = yield* proveCanTakePart(yield* proveReachesChat(principal, chat));
				return yield* chats.post(signedIn, canTakePart, {
					retryKey: input.retryKey,
					timeZone: input.timeZone,
					content: input.message,
					attachments: input.attachments,
					replyTo: input.replyTo,
					steerTurnId: input.steerTurnId,
				});
			}),
		);
	}),
);
