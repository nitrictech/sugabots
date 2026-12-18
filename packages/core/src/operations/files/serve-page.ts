import { ResourceHidden } from "@sugabots/contracts/errors/proofs";
import { filesContracts } from "@sugabots/contracts/operations/files";
import { Effect } from "effect";
import { Files } from "../../files/files.ts";
import { FilePages } from "../../files/pages.ts";
import { named } from "../../proofs/proof.ts";
import { proveReachesFile } from "../../proofs/reaches-file.ts";
import { defineOperation } from "../operation.ts";

export const servePage = defineOperation(filesContracts["files.servePage"], (principal, input) =>
	Effect.gen(function* () {
		const hidden = new ResourceHidden({ resource: "file" });
		if (principal._tag !== "MemberSession") return yield* hidden;
		const pages = yield* FilePages.Service;
		const files = yield* Files.Service;
		const { fileId, version, url } = yield* pages.resolve(input.token);
		return yield* named(principal, fileId, (principal, file) =>
			Effect.gen(function* () {
				const reach = yield* proveReachesFile(principal, file).pipe(Effect.mapError(() => hidden));
				const page = yield* files.getVersion(reach, version);
				if (page.kind !== "html") return yield* hidden;
				return {
					url,
					title: page.title,
					html: page.content,
					...(page.outsideRun && { outsideRun: page.outsideRun }),
				};
			}),
		);
	}),
);
