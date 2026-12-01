import { filesContracts } from "@sugabots/contracts/operations/files";
import { Effect } from "effect";
import { Chats } from "../../chats/chats/chats.ts";
import { proveCanEditFile } from "../../proofs/can-edit-file.ts";
import { proveIsMember } from "../../proofs/is-member.ts";
import { proveCanTakePart } from "../../proofs/project-permissions.ts";
import { named } from "../../proofs/proof.ts";
import { proveReachesChat } from "../../proofs/reaches-chat.ts";
import { proveReachesWrittenFile } from "../../proofs/reaches-file.ts";
import { defineOperation } from "../operation.ts";

export const startEditChat = defineOperation(
	filesContracts["files.startEditChat"],
	(principal, input) =>
		named(principal, input.fileId.toLowerCase(), (who, file) =>
			Effect.gen(function* () {
				const chats = yield* Chats.Service;
				const member = yield* proveIsMember(who);
				const edit = yield* proveCanEditFile(yield* proveReachesWrittenFile(who, file));
				return yield* chats.startEditChat(member, edit, input);
			}),
		),
);

export const requestEdit = defineOperation(
	filesContracts["files.requestEdit"],
	(principal, input) =>
		named(principal, input.fileId.toLowerCase(), (who, file) =>
			Effect.gen(function* () {
				const chats = yield* Chats.Service;
				const member = yield* proveIsMember(who);
				const edit = yield* proveCanEditFile(yield* proveReachesWrittenFile(who, file));
				const request = {
					retryKey: input.retryKey,
					content: input.message,
					botId: input.botId.toLowerCase(),
					instruction: input.instruction,
					attachments: input.attachments?.map((id) => id.toLowerCase()),
				};
				if (input.chatId === null) return yield* chats.requestEdit(member, null, edit, request);
				return yield* named(input.chatId.toLowerCase(), (chat) =>
					Effect.gen(function* () {
						const takePart = yield* proveCanTakePart(yield* proveReachesChat(who, chat));
						return yield* chats.requestEdit(member, takePart, edit, request);
					}),
				);
			}),
		),
);
