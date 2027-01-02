export { ChatFileNotFound as FileNotFound } from "@sugabots/contracts/errors/chat-reads";
export {
	FileTooLarge,
	TooManyUnsentAttachments,
	UnsentAttachmentsNotFound,
} from "@sugabots/contracts/errors/chats";
export * as ChatFileStore from "./chat-file-store.ts";

import { type FilePart, MAX_ATTACHMENTS_PER_MESSAGE } from "@sugabots/contracts";
import { ChatFileNotFound as FileNotFound } from "@sugabots/contracts/errors/chat-reads";
import {
	FileTooLarge,
	TooManyUnsentAttachments,
	UnsentAttachmentsNotFound,
} from "@sugabots/contracts/errors/chats";
import { type DomainError, userText } from "@sugabots/errors";
import { and, count, eq, inArray, isNotNull, isNull, lt, max, or, sql } from "drizzle-orm";
import {
	Config,
	Context,
	Duration,
	Effect,
	ErrorReporter,
	Layer,
	Option,
	Schema,
	Stream,
} from "effect";
import { BlobStore } from "../blob-store/blob-store.ts";
import { BlobDeletions } from "../blob-store/deletions.ts";
import { type AttachedFileRow, loadFileParts } from "../chats/store/file-parts.ts";
import {
	afterCommit,
	type Database,
	query,
	serviceOperations,
	type Transaction,
	transaction,
} from "../database/database.ts";
import {
	blobDeletion,
	chatFile,
	file,
	fileVersion,
	message,
	placedChat,
	toolCall,
	toolCallLongResult,
	turn,
	unsentAttachment,
} from "../database/schema.ts";
import { Ids, isUuid } from "../ids/ids.ts";
import { turnKeepsResults } from "../proofs/runs-turn.ts";
import { processLayer, Tier } from "../tiers.ts";

/**
 * Keeps private drafts and raw tool results. The `save_attached_file` trigger
 * saves each sent attachment as a project file with the same id. Chat tools
 * read the original version shared in the message. Removing a chat removes
 * its links and tool results, leaving saved files in the project.
 */
export interface Interface {
	/**
	 * Keeps `content` as a file in the chat. Fails with `FileTooLarge` when
	 * it is over `CHAT_FILE_MAX_BYTES` or what the blob store keeps, and with
	 * whatever `content.stream` fails with.
	 */
	readonly write: <E, G = never>(file: {
		chatId: string;
		/** The call whose result `content` is. */
		toolCallId: string;
		content: BlobStore.Content<E>;
		/**
		 * What must hold for the file to be kept, checked in the transaction
		 * that keeps it: when it fails, nothing is kept and the failure is
		 * this write's.
		 */
		fence?: Effect.Effect<void, G, Database | Transaction>;
	}) => Effect.Effect<FileDescription, E | G | FileTooLarge | BlobStore.Failure>;
	/**
	 * Keeps `content` as a file `uploaderId` uploaded to a project, unsent
	 * until it is attached to a message. Fails as `write` does, with
	 * `FileTooLarge` past `maxSize` bytes, and with `TooManyUnsentAttachments`,
	 * keeping nothing, when the uploader already has `maxUnsent` unsent
	 * attachments in the project. Uploads at the same moment may each pass that
	 * check, so it bounds them only roughly.
	 */
	readonly upload: <E>(file: {
		projectId: string;
		uploaderId: string;
		name: string;
		maxSize: number;
		maxUnsent: number;
		content: BlobStore.Content<E>;
	}) => Effect.Effect<
		UnsentAttachment,
		E | FileTooLarge | TooManyUnsentAttachments | BlobStore.Failure
	>;
	/**
	 * The file. Fails with `FileNotFound` when no file in the chat has that
	 * id, including when `fileId` is not an id at all, and for an unsent
	 * attachment. The stream fails with `FileNotFound` if the chat is deleted
	 * while it is read.
	 */
	readonly read: (file: {
		chatId: string;
		fileId: string;
	}) => Effect.Effect<StoredFile, FileNotFound | BlobStore.Failure>;
	/** The saved upload in this project, only while it has no chat and hasn't been imported. */
	readonly readProjectUpload: (file: {
		projectId: string;
		fileId: string;
	}) => Effect.Effect<StoredFile, FileNotFound | BlobStore.Failure>;
	/**
	 * A file attached to a message in the chat, as `read` gives it. Fails
	 * with `FileNotFound` for any other file, such as a tool call's result.
	 */
	readonly readMessageFile: (file: {
		chatId: string;
		fileId: string;
	}) => Effect.Effect<StoredFile, FileNotFound | BlobStore.Failure>;
	/**
	 * Attaches the unsent attachments `fileIds` to `messageId` in the order listed, and
	 * returns them in that order. Each must be one of `uploaderId`'s unsent
	 * attachments in the chat's project.
	 * When any is missing, including one removed for
	 * waiting too long, fails with `UnsentAttachmentsNotFound` and attaches none.
	 */
	readonly attach: (input: {
		chatId: string;
		messageId: string;
		uploaderId: string;
		fileIds: readonly string[];
	}) => Effect.Effect<readonly AttachedFileRow[], UnsentAttachmentsNotFound>;
	/** The files in the chat kept as tool calls' results: each call's file id, by the call's id. */
	readonly resultFiles: (chatId: string) => Effect.Effect<ReadonlyMap<string, string>>;
	/**
	 * Puts `content` in the blob store as a file for a bot's reply
	 * `messageId`, then runs `use` with it, for `use` to attach with
	 * `attachToReply`. The blob is written before `use` runs, so nothing `use`
	 * locks waits on it, and removed if `use` fails. Run outside a transaction:
	 * one that rolls back after `use` succeeds leaves cleanup to the worker.
	 */
	readonly withReplyFile: <A, E, R>(
		file: {
			chatId: string;
			messageId: string;
			name: string;
			contentType: string;
			content: Uint8Array;
		},
		use: (stored: StoredReplyFile) => Effect.Effect<A, E, R>,
	) => Effect.Effect<A, E | FileTooLarge | BlobStore.Failure, R>;
	/**
	 * Attaches `stored` to its reply, after the reply's other files. Fails with
	 * `TooManyReplyFiles` once the reply carries as many as a message can.
	 */
	readonly attachToReply: (stored: StoredReplyFile) => Effect.Effect<FilePart, TooManyReplyFiles>;
	/** The files a bot attached to its reply `messageId`, in the order attached. */
	readonly replyAttachments: (messageId: string) => Effect.Effect<readonly FilePart[]>;
	/**
	 * Removes the files a bot attached to its reply `messageId`, as when the
	 * reply starts again. Their blobs go once the enclosing transaction commits.
	 */
	readonly removeReplyAttachments: (reply: {
		chatId: string;
		messageId: string;
	}) => Effect.Effect<void>;
	/**
	 * Removes `fileId` when it is one of `uploaderId`'s unsent attachments in the
	 * given project, such as one taken off a message before it was sent. Anything
	 * else, a file already gone included, is left as it is.
	 */
	readonly removeUnsentAttachment: (file: {
		projectId: string;
		uploaderId: string;
		fileId: string;
	}) => Effect.Effect<void>;
	/**
	 * Removes every attachment still unsent `unsentFor` after it was uploaded, and
	 * returns how many. Deletions that cannot finish now stay queued.
	 */
	readonly removeUnsentAttachments: (unsentFor: Duration.Duration) => Effect.Effect<number>;
}

export class Service extends Context.Service<Service, Interface>()("@sugabots/core/ChatFileStore") {
	declare readonly [Tier]: "process";
}

export const make = Effect.gen(function* () {
	const operation = yield* serviceOperations<Interface>("ChatFileStore");
	const blobs = yield* BlobStore.Service;
	const ids = yield* Ids.Service;
	const maxFileBytes = yield* Config.option(maxFileBytesConfig);

	/**
	 * Puts `content` in the blob store at `keyOf`'s key for a new file id, with
	 * no row yet: a row is never without its blob. Staged, so its bytes are
	 * deleted unless the row is written, with `BlobDeletions.keepStaged`, in time.
	 */
	const putBlob = <E>(
		keyOf: (fileId: string) => BlobStore.Key,
		content: BlobStore.Content<E>,
		maxSize = Number.POSITIVE_INFINITY,
	) =>
		Effect.gen(function* () {
			const { contentType } = content;
			const limit = Math.min(
				maxSize,
				Option.getOrElse(maxFileBytes, () => Number.POSITIVE_INFINITY),
			);
			const stream =
				limit === Number.POSITIVE_INFINITY
					? content.stream
					: BlobStore.atMost(content.stream, limit);
			const id = yield* ids.next;
			const key = keyOf(id);
			const staged = yield* BlobDeletions.stage(key);
			const { size } = yield* blobs.put(key, { stream, contentType }).pipe(
				Effect.catchIf(
					(error) => error instanceof BlobStore.TooLarge,
					({ maxSize }) => new FileTooLarge({ maxSize }),
				),
			);
			return { described: { id, contentType, size } satisfies FileDescription, staged, key };
		});

	/** Keeps `content` as a new file at `keyOf`'s key, whose row `insertRow` writes. */
	const keep = <E, G = never>(
		keyOf: (fileId: string) => BlobStore.Key,
		content: BlobStore.Content<E>,
		insertRow: (kept: FileDescription) => Effect.Effect<unknown, never, Database | Transaction>,
		maxSize = Number.POSITIVE_INFINITY,
		fence: Effect.Effect<void, G, Database | Transaction> = Effect.void,
	) =>
		Effect.gen(function* () {
			const { described, staged, key } = yield* putBlob(keyOf, content, maxSize);
			yield* transaction(
				Effect.gen(function* () {
					yield* fence;
					yield* insertRow(described);
					yield* BlobDeletions.keepStaged(staged);
				}),
			).pipe(Effect.onError(() => removeBlob(key)));
			return described;
		});

	/**
	 * Triggers queue deletion with the rows. After commit we try immediate
	 * deletion. The worker retries any failures.
	 */
	const removedWithBlobs = <E, R>(
		method: keyof Interface & string,
		remove: Effect.Effect<ReadonlyArray<BlobPlace>, E, R>,
	) =>
		Effect.gen(function* () {
			const prefixes = (yield* transaction(remove)).map(blobKeyOf);
			// After the caller's transaction too, if it runs in one, so a rollback
			// never leaves a row whose blob has gone; on the service's own
			// database, as the transaction's Postgres session is another's once it commits.
			yield* afterCommit(
				operation(
					method,
					Effect.forEach(
						prefixes,
						(prefix) =>
							blobs.delete(prefix).pipe(
								Effect.andThen(
									query((db) => db.delete(blobDeletion).where(eq(blobDeletion.prefix, prefix))),
								),
								Effect.catchCause((cause) =>
									Effect.logWarning(
										"Removing a chat file's blob failed; it is deleted later",
										cause,
									),
								),
							),
						{ discard: true },
					),
				),
			);
			return prefixes.length;
		});

	/** Tries to remove a staged blob whose row was never kept. */
	const removeBlob = (key: BlobStore.Key) =>
		blobs
			.delete(key)
			.pipe(
				Effect.catchCause((cause) =>
					Effect.logWarning("Removing a chat file's blob failed", cause),
				),
			);

	/** Opens a file only if the scoped lookup still finds it. */
	const readFound = (fileId: string, find: Effect.Effect<FoundFile | undefined, never, Database>) =>
		Effect.gen(function* () {
			// The id comes from the model or a URL, and Postgres rejects a uuid
			// comparison against anything that is not one.
			if (!isUuid(fileId)) return yield* new FileNotFound({ fileId });
			const found = yield* find;
			if (!found) return yield* new FileNotFound({ fileId });
			// The file may have been deleted after the lookup.
			const stored = yield* blobs
				.get(found.key)
				.pipe(Effect.catchTag("BlobNotFound", () => Effect.fail(new FileNotFound({ fileId }))));
			const stream = stored.stream.pipe(
				Stream.catchTag("BlobNotFound", () => Stream.fail(new FileNotFound({ fileId }))),
			);
			return { id: found.id, name: found.name, ...stored, stream };
		});

	return Service.of({
		write: ({ chatId, toolCallId, content, fence }) =>
			operation(
				"write",
				keep(
					(fileId) => fileKey(chatId, fileId),
					content,
					(kept) =>
						query((db) => db.insert(toolCallLongResult).values({ ...kept, chatId, toolCallId })),
					undefined,
					fence,
				),
			),
		upload: ({ projectId, uploaderId, name, maxSize, maxUnsent, content }) =>
			operation(
				"upload",
				Effect.gen(function* () {
					const [{ unsent } = { unsent: 0 }] = yield* query((db) =>
						db
							.select({ unsent: count() })
							.from(chatFile)
							.where(unsentProjectUpload(projectId, uploaderId)),
					);
					if (unsent >= maxUnsent) return yield* new TooManyUnsentAttachments({ maxUnsent });
					const kept = yield* keep(
						uploadKey,
						content,
						(kept) =>
							query((db) =>
								db.insert(chatFile).values({
									...kept,
									uploadProjectId: projectId,
									kind: "attachment",
									uploaderId,
									name,
								}),
							),
						maxSize,
					);
					return { ...kept, name };
				}),
			),
		read: ({ chatId, fileId }) =>
			operation("read", readFound(fileId, findMessageFileOrResult(chatId, fileId))),
		readProjectUpload: ({ projectId, fileId }) =>
			operation("readProjectUpload", readFound(fileId, findProjectUpload(projectId, fileId))),
		readMessageFile: ({ chatId, fileId }) =>
			operation("readMessageFile", readFound(fileId, findMessageFile(chatId, fileId))),
		attach: ({ chatId, messageId, uploaderId, fileIds }) =>
			operation(
				"attach",
				transaction(
					Effect.gen(function* () {
						const wanted = [...new Set(fileIds)];
						// The ids come from the client, and Postgres rejects a uuid
						// comparison against anything that is not one.
						const invalid = wanted.filter((id) => !isUuid(id));
						if (invalid.length)
							return yield* new UnsentAttachmentsNotFound({ missingFileIds: invalid });
						const listedPosition = sql`case ${chatFile.id} ${sql.join(
							wanted.map((id, position) => sql`when ${id}::uuid then ${position}::integer`),
							sql` `,
						)} end`;
						const attached = yield* query((db) => {
							const projectOfChat = db
								.select({ projectId: placedChat.projectId })
								.from(placedChat)
								.where(eq(placedChat.id, chatId));
							return db
								.update(chatFile)
								.set({ chatId, messageId, position: listedPosition })
								.where(
									and(
										inArray(chatFile.id, wanted),
										or(
											eq(chatFile.uploadProjectId, projectOfChat),
											// Uploads made to a chat, before uploads moved to projects, are sent only
											// there. `removeUnsentAttachments` clears the last of them after a day,
											// and this branch can go then.
											eq(chatFile.chatId, chatId),
										),
										eq(chatFile.uploaderId, uploaderId),
										unsentAttachment,
									),
								)
								.returning({
									id: chatFile.id,
									name: chatFile.name,
									contentType: chatFile.contentType,
									size: chatFile.size,
								});
						});
						const listed = new Map(attached.map((one) => [one.id, one]));
						// Failing rolls back every claim, so the other files are still ready to send.
						if (attached.length !== wanted.length) {
							return yield* new UnsentAttachmentsNotFound({
								missingFileIds: wanted.filter((id) => !listed.has(id)),
							});
						}
						return wanted.flatMap((id) => listed.get(id) ?? []);
					}),
				),
			),
		resultFiles: (chatId) =>
			operation(
				"resultFiles",
				Effect.gen(function* () {
					const rows = yield* keptResults(chatId);
					return new Map(rows.map(({ id, toolCallId }) => [toolCallId, id]));
				}),
			),
		withReplyFile: ({ chatId, messageId, name, contentType, content }, use) =>
			operation(
				"withReplyFile",
				Effect.gen(function* () {
					const { described, staged, key } = yield* putBlob((fileId) => fileKey(chatId, fileId), {
						stream: Stream.succeed(content),
						contentType,
					});
					const stored = { ...described, chatId, messageId, name, staged } as StoredReplyFile;
					return yield* use(stored).pipe(Effect.onError(() => removeBlob(key)));
				}),
			),
		attachToReply: (stored) =>
			operation(
				"attachToReply",
				transaction(
					Effect.gen(function* () {
						const { id, chatId, messageId, name, contentType, size } = stored;
						// Locked, so files attached at once each take the next place, and the count holds.
						yield* query((db) =>
							db
								.select({ id: message.id })
								.from(message)
								.where(eq(message.id, messageId))
								.for("update"),
						);
						const [attached] = yield* query((db) =>
							db
								.select({ files: count(), last: max(chatFile.position) })
								.from(chatFile)
								.where(and(eq(chatFile.messageId, messageId), eq(chatFile.kind, "bot_attachment"))),
						);
						if ((attached?.files ?? 0) >= MAX_ATTACHMENTS_PER_MESSAGE)
							return yield* new TooManyReplyFiles();
						// A member can delete an earlier file while the reply is still being written.
						const position = (attached?.last ?? -1) + 1;
						yield* query((db) =>
							db.insert(chatFile).values({
								id,
								chatId,
								contentType,
								size,
								kind: "bot_attachment",
								name,
								messageId,
								position,
							}),
						);
						yield* BlobDeletions.keepStaged(stored.staged);
						return { type: "file", id, name, contentType, size } as const;
					}),
				),
			),
		replyAttachments: (messageId) =>
			operation(
				"replyAttachments",
				query((db) => loadFileParts(db, [messageId])).pipe(
					Effect.map((byMessage) => byMessage.get(messageId) ?? []),
				),
			),
		removeReplyAttachments: ({ chatId, messageId }) =>
			operation(
				"removeReplyAttachments",
				removedWithBlobs(
					"removeReplyAttachments",
					query((db) => {
						const attached = db
							.select({ id: chatFile.id })
							.from(chatFile)
							.where(and(eq(chatFile.messageId, messageId), eq(chatFile.kind, "bot_attachment")));
						// A reply can only be withdrawn before its uploads can be edited.
						return db
							.delete(file)
							.where(
								and(
									eq(file.createdInChatId, chatId),
									eq(file.kind, "upload"),
									inArray(file.id, attached),
								),
							)
							.returning({
								id: file.id,
								chatId: file.createdInChatId,
								uploadProjectId: sql<null>`null`,
							});
					}),
				).pipe(Effect.asVoid),
			),
		removeUnsentAttachment: ({ projectId, uploaderId, fileId }) =>
			operation(
				"removeUnsentAttachment",
				Effect.gen(function* () {
					// The id comes from the uploader's client, and Postgres rejects a
					// uuid comparison against anything that is not one.
					if (!isUuid(fileId)) return;
					yield* removedWithBlobs(
						"removeUnsentAttachment",
						query((db) =>
							db
								.delete(chatFile)
								.where(and(eq(chatFile.id, fileId), unsentProjectUpload(projectId, uploaderId)))
								.returning(blobPlaceColumns),
						),
					);
				}),
			),
		removeUnsentAttachments: (unsentFor) =>
			operation(
				"removeUnsentAttachments",
				Effect.gen(function* () {
					// Measured on the database's clock, which stamped `created_at`.
					return yield* removedWithBlobs(
						"removeUnsentAttachments",
						query((db) =>
							db
								.delete(chatFile)
								.where(
									and(
										unsentAttachment,
										lt(
											chatFile.createdAt,
											sql`now() - make_interval(secs => ${Duration.toSeconds(unsentFor)})`,
										),
									),
								)
								.returning(blobPlaceColumns),
						),
					);
				}),
			),
	});
});

export const layer = processLayer(Layer.effect(Service, make));

/**
 * The largest file kept, from `CHAT_FILE_MAX_BYTES`, below what the blob
 * store keeps. Unset, the blob store's limit is the only one.
 */
const maxFileBytesConfig = Config.schema(
	Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
	"CHAT_FILE_MAX_BYTES",
);

export interface FileDescription {
	id: string;
	contentType: string;
	/** In bytes. */
	size: number;
}

/** A file being read: its description, its name when it is an attachment, and its bytes. */
export interface StoredFile extends FileDescription {
	/** An attachment's name; a tool result has none. */
	name: string | undefined;
	stream: Stream.Stream<Uint8Array, FileNotFound | BlobStore.Failure>;
}

declare const storedReplyFile: unique symbol;

/**
 * A file for a bot's reply whose blob `withReplyFile` has written, for
 * `attachToReply` to attach. Only `withReplyFile` makes one.
 */
interface StoredReplyFile extends FileDescription {
	readonly [storedReplyFile]: true;
	readonly chatId: string;
	readonly messageId: string;
	readonly name: string;
	/** Deletes the blob unless `attachToReply` attaches it in time. */
	readonly staged: BlobDeletions.Staged;
}

/** A file a member uploaded and has not sent yet, with the name it had on their computer. */
export interface UnsentAttachment extends FileDescription {
	name: string;
}

export function unsentProjectUpload(projectId: string, uploaderId: string) {
	return and(
		eq(chatFile.uploadProjectId, projectId),
		eq(chatFile.uploaderId, uploaderId),
		unsentAttachment,
	);
}

/** An upload or attachment has a name. A tool result has none. */
interface FoundFile {
	id: string;
	name: string | undefined;
	key: BlobStore.Key;
}

const findProjectUpload = (projectId: string, fileId: string) =>
	Effect.map(
		query((db) =>
			db
				.select({ id: file.id, name: fileVersion.originalName, key: fileVersion.originalKey })
				.from(file)
				.innerJoin(fileVersion, and(eq(fileVersion.fileId, file.id), eq(fileVersion.number, 1)))
				.where(
					and(
						eq(file.id, fileId),
						eq(file.projectId, projectId),
						eq(file.kind, "upload"),
						isNull(file.createdInChatId),
					),
				),
		),
		([row]): FoundFile | undefined =>
			row?.key && row.name ? { id: row.id, name: row.name, key: row.key } : undefined,
	);

/** A file on a message in the chat: a sent attachment, or a bot's attachment to its reply. */
const findMessageFile = (chatId: string, fileId: string) =>
	Effect.map(
		query((db) =>
			db
				.select({ name: chatFile.name, ...blobPlaceColumns })
				.from(chatFile)
				.where(
					and(eq(chatFile.id, fileId), eq(chatFile.chatId, chatId), isNotNull(chatFile.messageId)),
				),
		),
		([found]): FoundFile | undefined =>
			found && { id: found.id, name: found.name, key: blobKeyOf(found) },
	);

const keptResults = (chatId: string, fileId?: string) =>
	query((db) =>
		db
			.select({ id: toolCallLongResult.id, toolCallId: toolCallLongResult.toolCallId })
			.from(toolCallLongResult)
			.innerJoin(toolCall, eq(toolCall.id, toolCallLongResult.toolCallId))
			.innerJoin(turn, eq(turn.id, toolCall.turnId))
			.where(
				and(
					eq(toolCallLongResult.chatId, chatId),
					fileId ? eq(toolCallLongResult.id, fileId) : undefined,
					turnKeepsResults(),
				),
			),
	);

/** A tool call's result kept in the chat. */
const findToolCallLongResult = (chatId: string, fileId: string) =>
	Effect.map(
		keptResults(chatId, fileId),
		([found]): FoundFile | undefined =>
			found && { id: found.id, name: undefined, key: fileKey(chatId, found.id) },
	);

/** Either file the chat's bots read: one on a message, or a tool call's result. */
const findMessageFileOrResult = (chatId: string, fileId: string) =>
	Effect.flatMap(findMessageFile(chatId, fileId), (found) =>
		found ? Effect.succeed(found) : findToolCallLongResult(chatId, fileId),
	);

export class TooManyReplyFiles
	extends Schema.TaggedError<TooManyReplyFiles>()("TooManyReplyFiles", {})
	implements DomainError
{
	readonly isRetryable = false;
	override readonly [ErrorReporter.severity] = "Info" as const;
	get userMessage() {
		return userText`A reply can carry at most ${MAX_ATTACHMENTS_PER_MESSAGE} files`;
	}
}

/** What a `chat_file` row says about where its blob is. */
const blobPlaceColumns = {
	id: chatFile.id,
	chatId: chatFile.chatId,
	uploadProjectId: chatFile.uploadProjectId,
};
type BlobPlace = { id: string; chatId: string | null; uploadProjectId: string | null };

/**
 * Where a `chat_file` row's blob is: a member's upload at its own key, sent or
 * not, and any other file in its chat's folder.
 */
function blobKeyOf({ id, chatId, uploadProjectId }: BlobPlace): BlobStore.Key {
	if (uploadProjectId !== null) return uploadKey(id);
	// `chat_file_destination_valid` gives every row that is not an upload a chat.
	if (chatId === null) throw new Error(`Chat file ${id} is neither an upload nor in a chat`);
	return fileKey(chatId, id);
}

/** Project uploads keep this key when sent or imported. */
export function uploadKey(fileId: string): BlobStore.Key {
	return BlobStore.key("attachments", fileId);
}

/** Long tool results, bot attachments, and uploads from before project uploads. */
export function fileKey(chatId: string, fileId: string): BlobStore.Key {
	return BlobStore.key("chats", chatId, "files", fileId);
}
