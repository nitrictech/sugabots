import { chatsContracts } from "@sugabots/contracts/operations/chats";
import { Effect } from "effect";
import { ChatFiles } from "../../chats/chats/chat-files.ts";
import { named } from "../../proofs/proof.ts";
import { proveOwnsUnsentAttachment } from "../../proofs/reaches-file.ts";
import { proveSignedInUser } from "../../proofs/signed-in-user.ts";
import { defineOperation } from "../operation.ts";

export const removeFile = defineOperation(chatsContracts["chats.removeFile"], (principal, input) =>
	Effect.gen(function* () {
		const files = yield* ChatFiles.Service;
		return yield* named(principal, input.projectId, input.fileId, (principal, project, file) =>
			Effect.gen(function* () {
				const isMember = yield* proveSignedInUser(principal);
				const reach = yield* proveOwnsUnsentAttachment(isMember, project, file);
				return yield* files.removeUnsentAttachment(file, reach);
			}),
		);
	}),
);
