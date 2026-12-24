import { ResourceHidden } from "@sugabots/contracts/errors/proofs";
import { workspaceContracts } from "@sugabots/contracts/operations/workspace";
import { Effect } from "effect";
import { sourceLinks } from "../../chats/assistant/source-links.ts";
import { WorkspaceSearch } from "../../chats/chats/workspace-search.ts";
import { recordTurnSources } from "../../chats/turns/turns.ts";
import { approvalRule, proveApproved } from "../../proofs/approved.ts";
import { proveInWorkspace } from "../../proofs/in-workspace.ts";
import { named } from "../../proofs/proof.ts";
import { proveReachSet } from "../../proofs/reach-set.ts";
import { defineOperation } from "../operation.ts";

/**
 * A bot's search of the workspace it works in, finding only what its turn
 * reaches within its bounds, as `chats.searchHistory` finds chats.
 */
export const searchInChat = defineOperation(
	workspaceContracts["workspaces.searchInChat"],
	(principal, input, call) =>
		Effect.gen(function* () {
			if (principal._tag !== "BotForAsker" && principal._tag !== "AutomationRun") {
				return yield* new ResourceHidden({ resource: "workspace" });
			}
			const searches = yield* WorkspaceSearch.Service;
			return yield* named(
				principal,
				principal.workspace,
				call,
				input,
				(principal, workspace, call, approvedInput) =>
					Effect.gen(function* () {
						const inWorkspace = yield* proveInWorkspace(principal, workspace);
						const approved = yield* proveApproved(
							principal,
							call,
							approvalRule(
								"workspaces.searchInChat",
								input.projectId ? { projectId: input.projectId } : "all",
							),
							approvedInput,
							workspace,
						);
						const found = yield* searches.search(
							proveReachSet(inWorkspace, approved),
							approved.input.query,
							WorkspaceSearch.forTurns,
						);
						yield* recordTurnSources(principal.value, {
							access: approved.directAccess,
							projects: Object.values(found).flatMap((hits) => hits.map((hit) => hit.projectId)),
						});
						const links = yield* sourceLinks(approved.directAccess);
						if (!links) return found;
						const sources: Record<string, string> = {};
						for (const chat of found.chats) sources[chat.id] = links.chat(chat.id);
						for (const file of found.files) sources[file.id] = links.file(file.projectId, file.id);
						for (const automation of found.automations)
							sources[automation.id] = links.automation(automation.projectId, automation.id);
						for (const hit of found.messages) {
							if (hit.kind === "run") sources[hit.id] = links.chat(hit.runChatId, hit.id);
							else
								for (const match of hit.matches)
									sources[match.id] = links.chat(hit.chatId, match.id);
						}
						return { ...found, sources };
					}),
			);
		}),
);
