import { Clock, Effect, Equal, Hash, RcMap, Semaphore } from "effect";
import type { BlobStore } from "../../blob-store/blob-store.ts";
import type { ChatFileStore } from "../../files/chat-file-store.ts";

const MAX_PARSERS = 2;

export type DocumentFormat = "pdf" | "docx";
export type DocumentText =
	| { readonly text: string; readonly warning?: string }
	| { readonly refused: string };

interface DocumentFile {
	readonly id: string;
	readonly format: DocumentFormat;
	readonly bytes: Effect.Effect<Uint8Array, ChatFileStore.FileNotFound | BlobStore.Failure>;
	/** When to give up reading it, in milliseconds since the epoch. */
	readonly deadline: number;
}

// Equal by id alone: a file's bytes never change.
class DocumentRead implements Equal.Equal {
	readonly file: DocumentFile;
	constructor(file: DocumentFile) {
		this.file = file;
	}
	[Hash.symbol]() {
		return Hash.string(this.file.id);
	}
	[Equal.symbol](other: Equal.Equal): boolean {
		return other instanceof DocumentRead && other.file.id === this.file.id;
	}
}

/** Share the same parse while several requests read one file. */
export const makeDocumentReader = (
	extractDocumentText: (format: DocumentFormat, bytes: Uint8Array) => Promise<DocumentText>,
) =>
	Effect.gen(function* () {
		const parsers = yield* Semaphore.make(MAX_PARSERS);
		const reads = yield* RcMap.make({
			lookup: ({ file }: DocumentRead) =>
				Effect.gen(function* () {
					const remaining = file.deadline - (yield* Clock.currentTimeMillis);
					return yield* file.bytes.pipe(
						Effect.flatMap((bytes) =>
							Effect.tryPromise(() => extractDocumentText(file.format, bytes)).pipe(
								Effect.catch((cause) =>
									Effect.as(
										Effect.logError("The document reader failed", { format: file.format, cause }),
										{
											refused:
												"Couldn't read this document. Ask for a smaller section or pasted text.",
										},
									),
								),
							),
						),
						parsers.withPermit,
						Effect.timeout(Math.max(0, remaining)),
					);
				}),
		});
		return (file: DocumentFile) => RcMap.get(reads, new DocumentRead(file));
	});
export type DocumentReader = Effect.Success<ReturnType<typeof makeDocumentReader>>;
