import { chatsContracts } from "@sugabots/contracts/operations/chats";
import { Effect } from "effect";
import { ChatFiles } from "../../chats/chats/chat-files.ts";
import { named } from "../../proofs/proof.ts";
import { proveReachesProject } from "../../proofs/reaches-project.ts";
import { proveSignedInUser } from "../../proofs/signed-in-user.ts";
import { defineOperation } from "../operation.ts";

export const uploadFile = defineOperation(chatsContracts["chats.uploadFile"], (principal, input) =>
	named(principal, input.projectId, (who, project) =>
		Effect.gen(function* () {
			const files = yield* ChatFiles.Service;
			const member = yield* proveSignedInUser(who);
			const reach = yield* proveReachesProject(who, project);
			return yield* files.upload(member, reach, {
				name: input.name,
				type: input.type,
				stream: input.content,
			});
		}),
	),
);
