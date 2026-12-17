import { chatsContracts } from "@sugabots/contracts/operations/chats";
import { Effect } from "effect";
import { ChatFiles } from "../../chats/chats/chat-files.ts";
import { proveIsMember } from "../../proofs/is-member.ts";
import { named } from "../../proofs/proof.ts";
import { proveOwnsUnsentAttachment } from "../../proofs/reaches-file.ts";
import { proveReachesProject } from "../../proofs/reaches-project.ts";
import { defineOperation } from "../operation.ts";

export const removeFirstAttachment = defineOperation(
	chatsContracts["chats.removeFirstAttachment"],
	(principal, input) =>
		named(principal, input.projectId, (who, project) =>
			Effect.gen(function* () {
				const files = yield* ChatFiles.Service;
				const member = yield* proveIsMember(who);
				const reach = yield* proveReachesProject(who, project);
				return yield* files.removeFirstAttachment(member, reach, input.fileId);
			}),
		),
);

export const removeFile = defineOperation(chatsContracts["chats.removeFile"], (principal, input) =>
	Effect.gen(function* () {
		const files = yield* ChatFiles.Service;
		return yield* named(principal, input.chatId, input.fileId, (principal, chat, file) =>
			Effect.gen(function* () {
				const isMember = yield* proveIsMember(principal);
				const reach = yield* proveOwnsUnsentAttachment(isMember, chat, file);
				return yield* files.removeUnsentAttachment(file, reach);
			}),
		);
	}),
);
