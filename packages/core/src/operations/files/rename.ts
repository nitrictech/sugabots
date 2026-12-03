import { filesContracts } from "@sugabots/contracts/operations/files";
import { Effect } from "effect";
import { Files } from "../../files/files.ts";
import { proveCanEditFile } from "../../proofs/can-edit-file.ts";
import { named } from "../../proofs/proof.ts";
import { proveReachesFile } from "../../proofs/reaches-file.ts";
import { defineOperation } from "../operation.ts";

export const rename = defineOperation(filesContracts["files.rename"], (principal, input) =>
	named(principal, input.fileId.toLowerCase(), (who, file) =>
		Effect.gen(function* () {
			const files = yield* Files.Service;
			const edit = yield* proveCanEditFile(yield* proveReachesFile(who, file));
			return yield* files.rename(edit, input.title);
		}),
	),
);
