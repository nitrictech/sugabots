import { fileImageAddress } from "@sugabots/contracts/http";
import { filesContracts } from "@sugabots/contracts/operations/files";
import { Effect } from "effect";
import { FileImages } from "../../files/images.ts";
import { proveCanEditFile } from "../../proofs/can-edit-file.ts";
import { named } from "../../proofs/proof.ts";
import { proveReachesFile } from "../../proofs/reaches-file.ts";
import { defineOperation } from "../operation.ts";

/** A signed-in member who may change the file's project may add images to it. */
export const keepImage = defineOperation(filesContracts["files.keepImage"], (principal, input) =>
	Effect.gen(function* () {
		const images = yield* FileImages.Service;
		return yield* named(principal, input.fileId.toLowerCase(), (principal, file) =>
			Effect.gen(function* () {
				const canEdit = yield* proveCanEditFile(yield* proveReachesFile(principal, file));
				const kept = yield* images.keep(canEdit, { type: input.type, stream: input.content });
				return { address: fileImageAddress(kept) };
			}),
		);
	}),
);
