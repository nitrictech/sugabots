import { chatsContracts } from "@sugabots/contracts/operations/chats";
import { Effect } from "effect";
import { ChatFiles } from "../../chats/chats/chat-files.ts";
import { proveIsMember } from "../../proofs/is-member.ts";
import { proveCanTakePart } from "../../proofs/project-permissions.ts";
import { named } from "../../proofs/proof.ts";
import { proveReachesChat } from "../../proofs/reaches-chat.ts";
import { proveReachesProject } from "../../proofs/reaches-project.ts";
import { defineOperation } from "../operation.ts";

export const uploadFirstAttachment = defineOperation(
	chatsContracts["chats.uploadFirstAttachment"],
	(principal, input) =>
		named(principal, input.projectId, (who, project) =>
			Effect.gen(function* () {
				const files = yield* ChatFiles.Service;
				const member = yield* proveIsMember(who);
				const reach = yield* proveReachesProject(who, project);
				return yield* files.upload(member, reach, {
					name: input.name,
					type: input.type,
					stream: input.content,
				});
			}),
		),
);

export const uploadFile = defineOperation(chatsContracts["chats.uploadFile"], (principal, input) =>
	Effect.gen(function* () {
		const files = yield* ChatFiles.Service;
		return yield* named(principal, input.chatId, (principal, chat) =>
			Effect.gen(function* () {
				const isMember = yield* proveIsMember(principal);
				const canTakePart = yield* proveCanTakePart(yield* proveReachesChat(principal, chat));
				return yield* files.upload(isMember, canTakePart, {
					name: input.name,
					type: input.type,
					stream: input.content,
				});
			}),
		);
	}),
);
