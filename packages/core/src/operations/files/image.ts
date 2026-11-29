import { filesContracts } from "@sugabots/contracts/operations/files";
import { Effect } from "effect";
import { FileImages } from "../../files/images.ts";
import { named } from "../../proofs/proof.ts";
import { proveReachesWrittenFile } from "../../proofs/reaches-file.ts";
import { defineOperation } from "../operation.ts";

/** Whoever reaches the file sees the images it keeps. */
export const image = defineOperation(filesContracts["files.image"], (principal, input) =>
	Effect.gen(function* () {
		const images = yield* FileImages.Service;
		return yield* named(principal, input.fileId.toLowerCase(), (principal, file) =>
			Effect.flatMap(proveReachesWrittenFile(principal, file), (reach) =>
				images.read(reach, input.imageId),
			),
		);
	}),
);
