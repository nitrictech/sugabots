import type { ListedFile } from "@sugabots/contracts";
import { ResourceHidden } from "@sugabots/contracts/errors/proofs";
import { filesContracts } from "@sugabots/contracts/operations/files";
import { Effect } from "effect";
import { sourceLinks } from "../../chats/assistant/source-links.ts";
import { recordTurnSources } from "../../chats/turns/turns.ts";
import { Files } from "../../files/files.ts";
import { approvalRule, proveApproved } from "../../proofs/approved.ts";
import { named } from "../../proofs/proof.ts";
import { proveReachesChat } from "../../proofs/reaches-chat.ts";
import { proveReachesFile } from "../../proofs/reaches-file.ts";
import { defineOperation } from "../operation.ts";

export const listWritten = defineOperation(
	filesContracts["files.listWritten"],
	(principal, input, call) =>
		Effect.gen(function* () {
			const files = yield* Files.Service;
			if (principal._tag !== "BotForAsker" && principal._tag !== "AutomationRun") {
				return yield* new ResourceHidden({ resource: "chat" });
			}
			return yield* named(
				principal,
				principal.chat,
				call,
				input,
				(principal, chat, call, approvedInput) =>
					Effect.gen(function* () {
						const reach = yield* proveReachesChat(principal, chat);
						const approved = yield* proveApproved(
							principal,
							call,
							approvalRule("files.listWritten"),
							approvedInput,
							chat,
						);
						const listed = yield* files.listForTurn(reach, approved);
						return { files: listed.map(listing) };
					}),
			);
		}),
);

export const readWritten = defineOperation(
	filesContracts["files.readWritten"],
	(principal, input, call) =>
		Effect.gen(function* () {
			const files = yield* Files.Service;
			return yield* named(
				principal,
				input.fileId.toLowerCase(),
				call,
				input,
				(principal, file, call, approvedInput) =>
					Effect.gen(function* () {
						const reach = yield* proveReachesFile(principal, file, "byProjectAccess");
						const approved = yield* proveApproved(
							principal,
							call,
							approvalRule("files.readWritten", { projectId: reach.project.id }),
							approvedInput,
							file,
						);
						const written = yield* files.readWritten(reach, approved);
						yield* recordTurnSources(principal.value, {
							access: approved.directAccess,
							projects: [reach.project.id],
						});
						const links = yield* sourceLinks(approved.directAccess);
						return {
							...(links && { link: links.file(reach.project.id, written.id) }),
							status: "found" as const,
							...listing(written),
							revision: written.revision,
							content: written.content,
						};
					}),
			);
		}),
);

const listing = <Kind extends ListedFile["kind"]>({
	id,
	kind,
	title,
	version,
	updatedAt,
}: ListedFile & { kind: Kind }) => ({
	fileId: id,
	kind,
	title,
	version,
	updatedAt,
});
