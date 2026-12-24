import { ActionForbidden } from "@sugabots/contracts/errors/proofs";
import { chatsContracts } from "@sugabots/contracts/operations/chats";
import { Effect } from "effect";
import { Chats } from "../../chats/chats/chats.ts";
import { Files } from "../../files/files.ts";
import type { Principal } from "../../principal.ts";
import { changesIn } from "../../proofs/project-permissions.ts";
import { named } from "../../proofs/proof.ts";
import { proveReachesFile } from "../../proofs/reaches-file.ts";
import { proveReachesProject } from "../../proofs/reaches-project.ts";
import { holdRequiredAccess } from "../../proofs/required-access.ts";
import { proveSignedInUser } from "../../proofs/signed-in-user.ts";
import { defineOperation } from "../operation.ts";
import { underProjectsLock } from "../projects/locking.ts";

export const startProjectChat = defineOperation(
	chatsContracts["chats.startProjectChat"],
	(principal, input) =>
		Effect.gen(function* () {
			const chats = yield* Chats.Service;
			const { requires, fileCopies = [] } = input;
			const start = (principal: Principal, reviewed?: Chats.ReviewedRequest) =>
				named(principal, input.projectId, (principal, project) =>
					Effect.gen(function* () {
						const signedIn = yield* proveSignedInUser(principal);
						const reach = yield* proveReachesProject(principal, project);
						if (reach.facts.defaultOf?.deleted)
							return yield* new ActionForbidden({ proof: "CanTakePart" });
						if (reviewed) {
							const changes = fileCopies.length > 0 || requires?.resource.kind === "computer";
							if (changes && !changesIn(reach.as, reach.facts))
								return yield* new ActionForbidden({ proof: "CanChangeChat" });
							for (const { fileId } of fileCopies)
								yield* named(principal.value, fileId, (principal, file) =>
									Effect.asVoid(proveReachesFile(principal, file)),
								);
							if (requires) yield* holdRequiredAccess(reach, requires);
						}
						return yield* chats.startProjectChat(
							signedIn,
							reach,
							{
								retryKey: input.retryKey,
								timeZone: input.timeZone,
								content: input.message,
								attachments: input.attachments,
							},
							reviewed,
						);
					}),
				);
			if (!requires && !input.fileCopies) return yield* start(principal);

			const files = yield* Files.Service;
			// Stored before the transaction, so what a refused request stored is still deleted later.
			const copies = yield* Effect.forEach(fileCopies, (reviewed) =>
				named(principal, reviewed.fileId, (principal, file) =>
					Effect.flatMap(proveReachesFile(principal, file), (reach) =>
						files.prepareCopy(reach, reviewed),
					),
				),
			);
			// Nobody's place in a project changes under this lock, so the checks hold until it commits.
			return yield* underProjectsLock(principal, input.projectId, ({ principal }) =>
				start(principal.value, { requires, fileCopies, copies }),
			);
		}),
);
