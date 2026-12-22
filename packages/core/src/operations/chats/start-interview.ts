import { chatsContracts } from "@sugabots/contracts/operations/chats";
import { Effect } from "effect";
import { Chats } from "../../chats/chats/chats.ts";
import { proveCanManageBot } from "../../proofs/can-manage-bot.ts";
import { named } from "../../proofs/proof.ts";
import { proveReachesBot } from "../../proofs/reaches-bot.ts";
import { proveSignedInUser } from "../../proofs/signed-in-user.ts";
import { defineOperation } from "../operation.ts";

export const startInterview = defineOperation(
	chatsContracts["chats.startInterview"],
	(principal, input) =>
		Effect.gen(function* () {
			const chats = yield* Chats.Service;
			return yield* named(principal, input.botId, (principal, bot) =>
				Effect.gen(function* () {
					const signedIn = yield* proveSignedInUser(principal);
					const reach = yield* proveReachesBot(principal, bot);
					const canManage = yield* proveCanManageBot(principal, bot);
					return yield* chats.startInterview(signedIn, reach, canManage);
				}),
			);
		}),
);
