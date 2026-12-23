import { filesContracts } from "@sugabots/contracts/operations/files";
import { Effect } from "effect";
import { Files } from "../../files/files.ts";
import { proveCanEditFile } from "../../proofs/can-edit-file.ts";
import { named } from "../../proofs/proof.ts";
import { proveReachesFile } from "../../proofs/reaches-file.ts";
import { proveReachesProject } from "../../proofs/reaches-project.ts";
import { proveSignedInUser } from "../../proofs/signed-in-user.ts";
import { defineOperation } from "../operation.ts";
import { underProjectsLock } from "../projects/locking.ts";

export const create = defineOperation(filesContracts["files.create"], (principal, input) => {
	const createFile = () =>
		named(principal, input.projectId, (who, project) =>
			Effect.gen(function* () {
				const files = yield* Files.Service;
				const member = yield* proveSignedInUser(who);
				const reach = yield* proveReachesProject(who, project);
				return yield* files.createInProject(reach, member, input.kind, input.uploadId);
			}),
		);
	return input.uploadId ? underProjectsLock(principal, input.projectId, createFile) : createFile();
});

export const importUpload = defineOperation(
	filesContracts["files.importUpload"],
	(principal, input) =>
		named(principal, input.fileId.toLowerCase(), (who, file) =>
			Effect.gen(function* () {
				const files = yield* Files.Service;
				const edit = yield* proveCanEditFile(yield* proveReachesFile(who, file));
				return yield* files.importUpload(edit, input.content);
			}),
		),
);

export const original = defineOperation(filesContracts["files.original"], (principal, input) =>
	named(principal, input.fileId.toLowerCase(), (who, file) =>
		Effect.gen(function* () {
			const files = yield* Files.Service;
			return yield* files.original(yield* proveReachesFile(who, file));
		}),
	),
);
