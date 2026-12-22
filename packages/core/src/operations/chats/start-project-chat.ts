import { chatsContracts } from "@sugabots/contracts/operations/chats";
import { Effect } from "effect";
import { Chats } from "../../chats/chats/chats.ts";
import { named } from "../../proofs/proof.ts";
import { proveReachesProject } from "../../proofs/reaches-project.ts";
import { proveSignedInUser } from "../../proofs/signed-in-user.ts";
import { defineOperation } from "../operation.ts";

export const startProjectChat = defineOperation(
	chatsContracts["chats.startProjectChat"],
	(principal, input) =>
		Effect.gen(function* () {
			const chats = yield* Chats.Service;
			return yield* named(principal, input.projectId, (principal, project) =>
				Effect.gen(function* () {
					const signedIn = yield* proveSignedInUser(principal);
					// A member who reaches a project takes part in its chats.
					const reach = yield* proveReachesProject(principal, project);
					return yield* chats.startProjectChat(signedIn, reach, {
						retryKey: input.retryKey,
						content: input.message,
						attachments: input.attachments,
					});
				}),
			);
		}),
);
