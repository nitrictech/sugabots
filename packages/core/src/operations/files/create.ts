import { filesContracts } from "@sugabots/contracts/operations/files";
import { Effect } from "effect";
import { Files } from "../../files/files.ts";
import { named } from "../../proofs/proof.ts";
import { proveReachesProject } from "../../proofs/reaches-project.ts";
import { proveSignedInUser } from "../../proofs/signed-in-user.ts";
import { defineOperation } from "../operation.ts";

export const create = defineOperation(filesContracts["files.create"], (principal, input) =>
	named(principal, input.projectId, (who, project) =>
		Effect.gen(function* () {
			const files = yield* Files.Service;
			const member = yield* proveSignedInUser(who);
			const reach = yield* proveReachesProject(who, project);
			return yield* files.createInProject(reach, member, input.kind);
		}),
	),
);
