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

export const requestEdit = defineOperation(
	filesContracts["files.requestEdit"],
	(principal, input) =>
		named(principal, input.fileId.toLowerCase(), input.chatId.toLowerCase(), (who, file, chat) =>
			Effect.gen(function* () {
				const chats = yield* Chats.Service;
				const member = yield* proveIsMember(who);
				const edit = yield* proveCanEditFile(yield* proveReachesWrittenFile(who, file));
				const takePart = yield* proveCanTakePart(yield* proveReachesChat(who, chat));
				return yield* chats.requestEdit(member, takePart, edit, {
					retryKey: input.retryKey,
					content: input.message,
					botId: input.botId.toLowerCase(),
					instruction: input.instruction,
				});
			}),
		),
);
