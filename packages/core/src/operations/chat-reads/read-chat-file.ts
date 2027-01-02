import { ResourceHidden } from "@sugabots/contracts/errors/proofs";
import { chatReadsContracts } from "@sugabots/contracts/operations/chat-reads";
import { Effect } from "effect";
import { sourceLinks } from "../../chats/assistant/source-links.ts";
import { ChatFiles } from "../../chats/chats/chat-files.ts";
import { recordTurnSources } from "../../chats/turns/turns.ts";
import { approvalRule, proveApproved } from "../../proofs/approved.ts";
import { named } from "../../proofs/proof.ts";
import { proveReachesChatFile, proveReachesChatFileInChat } from "../../proofs/reaches-file.ts";
import { defineOperation } from "../operation.ts";

export const readChatFile = defineOperation(
	chatReadsContracts["chats.readChatFile"],
	(principal, input, call) => {
		if (principal._tag !== "BotForAsker" && principal._tag !== "AutomationRun") {
			return new ResourceHidden({ resource: "file" });
		}
		const { file: fileId, chat: chatId } = input;
		return named(principal, fileId, call, input, (principal, file, call, approvedInput) =>
			Effect.gen(function* () {
				const files = yield* ChatFiles.Service;
				const reach = yield* chatId === undefined
					? proveReachesChatFile(principal, file)
					: named(chatId, (expectedChat) =>
							proveReachesChatFileInChat(principal, expectedChat, file),
						);
				const approved = yield* proveApproved(
					principal,
					call,
					approvalRule("chats.readChatFile", { projectId: reach.projectId }),
					approvedInput,
					file,
				);
				const result = yield* files.readForTurn(reach, approved);
				// Even a refusal can describe the file's type or size.
				yield* recordTurnSources(principal.value, {
					access: approved.directAccess,
					...(reach.chat === null ? { projects: [reach.projectId] } : { chats: [reach.chat] }),
				});
				const links = yield* sourceLinks(approved.directAccess);
				if (!links || "refused" in result) return result;
				const link =
					reach.chat === null
						? links.file(reach.projectId, reach.file.value)
						: links.chat(reach.chat);
				return { ...result, link };
			}),
		);
	},
);
