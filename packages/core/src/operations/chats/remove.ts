import { chatsContracts } from "@sugabots/contracts/operations/chats";
import { Effect } from "effect";
import { Chats } from "../../chats/chats/chats.ts";
import { proveCanDeleteProject } from "../../proofs/project-permissions.ts";
import { named } from "../../proofs/proof.ts";
import { proveReachesProject } from "../../proofs/reaches-project.ts";
import { defineOperation } from "../operation.ts";
import { underProjectsLock } from "../projects/locking.ts";

export const remove = defineOperation(chatsContracts["chats.remove"], (principal, input) =>
	underProjectsLock(principal, input.projectId, (lock) =>
		named(input.projectId, input.chatId, (project, chat) =>
			Effect.gen(function* () {
				const chats = yield* Chats.Service;
				const reach = yield* proveReachesProject(lock.principal, project);
				return yield* chats.remove(yield* proveCanDeleteProject(lock, reach), chat);
			}),
		),
	),
);
