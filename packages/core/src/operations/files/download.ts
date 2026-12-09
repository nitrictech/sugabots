import { ResourceHidden } from "@sugabots/contracts/errors/proofs";
import { filesContracts } from "@sugabots/contracts/operations/files";
import { Effect } from "effect";
import { FileDownloads } from "../../files/exports/downloads.ts";
import { named } from "../../proofs/proof.ts";
import { proveReachesFile } from "../../proofs/reaches-file.ts";
import { defineOperation } from "../operation.ts";

/** Whoever reaches a markdown file may save it as a Word file. */
export const downloadWord = defineOperation(
	filesContracts["files.downloadWord"],
	(principal, input) =>
		Effect.gen(function* () {
			const downloads = yield* FileDownloads.Service;
			return yield* named(principal, input.fileId.toLowerCase(), (principal, file) =>
				Effect.flatMap(proveReachesFile(principal, file), downloads.word),
			);
		}),
);

/** Whoever reaches a deck may save it as a PowerPoint file. */
export const downloadPowerPoint = defineOperation(
	filesContracts["files.downloadPowerPoint"],
	(principal, input) =>
		Effect.gen(function* () {
			const downloads = yield* FileDownloads.Service;
			return yield* named(principal, input.fileId.toLowerCase(), (principal, file) =>
				Effect.flatMap(proveReachesFile(principal, file), downloads.powerPoint),
			);
		}),
);

/** Whoever reaches a document or deck may save it as a PDF. */
export const downloadPdf = defineOperation(
	filesContracts["files.downloadPdf"],
	(principal, input) =>
		Effect.gen(function* () {
			const downloads = yield* FileDownloads.Service;
			return yield* named(principal, input.fileId.toLowerCase(), (principal, file) =>
				Effect.flatMap(proveReachesFile(principal, file), downloads.pdf),
			);
		}),
);

export const downloadBoard = defineOperation(
	filesContracts["files.downloadBoard"],
	(principal, { fileId, version }) =>
		Effect.gen(function* () {
			if (principal._tag !== "MemberSession")
				return yield* new ResourceHidden({ resource: "file" });
			const downloads = yield* FileDownloads.Service;
			return yield* named(principal, fileId.toLowerCase(), (principal, file) =>
				Effect.flatMap(proveReachesFile(principal, file), (reach) =>
					downloads.board(reach, version),
				),
			);
		}),
);
