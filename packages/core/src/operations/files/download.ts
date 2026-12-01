import { filesContracts } from "@sugabots/contracts/operations/files";
import { Effect } from "effect";
import { FileDownloads } from "../../files/exports/downloads.ts";
import { named } from "../../proofs/proof.ts";
import { proveReachesWrittenFile } from "../../proofs/reaches-file.ts";
import { defineOperation } from "../operation.ts";

/** Whoever reaches a markdown file may save it as a Word file. */
export const downloadWord = defineOperation(
	filesContracts["files.downloadWord"],
	(principal, input) =>
		Effect.gen(function* () {
			const downloads = yield* FileDownloads.Service;
			return yield* named(principal, input.fileId.toLowerCase(), (principal, file) =>
				Effect.flatMap(proveReachesWrittenFile(principal, file), downloads.word),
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
				Effect.flatMap(proveReachesWrittenFile(principal, file), downloads.powerPoint),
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
				Effect.flatMap(proveReachesWrittenFile(principal, file), downloads.pdf),
			);
		}),
);
