export * as Files from "./files.ts";

import {
	type FileAuthor,
	type FileWritten,
	type ListedFile,
	type ListedFileVersion,
	type ListedMessageFile,
	type ListedWrittenFile,
	MAX_FILE_CONTENT_CHARACTERS,
	type WrittenFile,
	type WrittenFileKind,
} from "@sugabots/contracts";
import {
	FileContentTooLarge,
	FileEditTextUnmatched,
	FileKindFixed,
	FileStale,
	InvalidFileWrite,
} from "@sugabots/contracts/errors/files";
import {
	ActionForbidden,
	ApprovalRefused,
	ResourceHidden,
} from "@sugabots/contracts/errors/proofs";
import type { InputOf } from "@sugabots/contracts/operations";
import { and, desc, eq, type SQL } from "drizzle-orm";
import { Context, Effect, Layer, Stream } from "effect";
import { BlobStore } from "../blob-store/blob-store.ts";
import { BlobDeletions } from "../blob-store/deletions.ts";
import {
	commitWrittenFile,
	executionFence,
	type FenceRefusal,
	replayWrittenFile,
} from "../chats/turns/turns.ts";
import {
	type Database,
	type Executor,
	query,
	serviceOperations,
	type Transaction,
	transaction,
	writtenRow,
} from "../database/database.ts";
import {
	automationRun,
	type BotRow,
	bot,
	type ChatFileRow,
	chatFile,
	type FileRow,
	type FileVersionRow,
	file,
	fileVersion,
	member,
	message,
	placedChat,
} from "../database/schema.ts";
import { Ids, isUuid } from "../ids/ids.ts";
import type { BotPrincipal } from "../principal.ts";
import type { Approved } from "../proofs/approved.ts";
import type { CanChangeFile } from "../proofs/can-change-file.ts";
import type { CanManageChats } from "../proofs/chat-permissions.ts";
import type { CanChangeChat } from "../proofs/project-permissions.ts";
import type { ReachesChat } from "../proofs/reaches-chat.ts";
import type { ReachesFile } from "../proofs/reaches-file.ts";
import type { ReachesPage } from "../proofs/reaches-page.ts";
import type { ReachesProject } from "../proofs/reaches-project.ts";
import { processLayer, Tier } from "../tiers.ts";

/**
 * The files bots write in versions, for operations that have proved their
 * principal reaches them, and a project's list of files, which also lists
 * those attached to messages in its chats. A written file is reached through
 * the chat it was made in: a project's by the members in the project, a bot's
 * by whoever reaches the bot. One made in an automation's run belongs to the
 * automation's feed, which lists the run. A file on a message is read through
 * its chat (see `chats/chats/chat-files.ts`). Deleting a written file takes
 * managing the chats of its project.
 */
export interface Interface {
	/**
	 * The files bots wrote in the project `reach` is about, and those attached
	 * to messages in its chats, newest change first.
	 */
	readonly listInProject: <P, J>(reach: ReachesProject<P, J>) => Effect.Effect<ListedFile[]>;
	/** The written file `reach` is about, at its current version. */
	readonly get: <P, F>(reach: ReachesFile<P, F>) => Effect.Effect<WrittenFile, ResourceHidden>;
	/** What the written file is, without reading its content. */
	readonly summary: <P, F>(
		reach: ReachesFile<P, F>,
	) => Effect.Effect<ListedWrittenFile, ResourceHidden>;
	/** Its versions, newest first. */
	readonly versions: <P, F>(
		reach: ReachesFile<P, F>,
	) => Effect.Effect<ListedFileVersion[], ResourceHidden>;
	readonly getVersion: <P, F>(
		reach: ReachesFile<P, F>,
		version: number,
	) => Effect.Effect<WrittenFile, ResourceHidden>;
	readonly servePage: <P, F>(
		reach: ReachesPage<P, F>,
	) => Effect.Effect<{ title: string; html: string }, ResourceHidden>;
	/** Deletes the written file with every version of it; its stored content is removed after. */
	readonly remove: <P, F>(
		reach: ReachesFile<P, F>,
		canManage: CanManageChats<P, F>,
	) => Effect.Effect<void, ResourceHidden>;
	readonly listWritten: <P, C, X>(
		reach: ReachesChat<P, C>,
		approved: Approved<P, X, [C], "files.listWritten">,
	) => Effect.Effect<ListedWrittenFile[]>;
	readonly readWritten: <P, F, X>(
		reach: ReachesFile<P, F>,
		approved: Approved<P, X, [F], "files.readWritten">,
	) => Effect.Effect<WrittenFile, ResourceHidden>;
	/** Writes the new file `approved.input` describes. */
	readonly create: <P, C, X>(
		canChange: CanChangeChat<P, C>,
		approved: Approved<P, X, [C], "files.write">,
	) => Effect.Effect<
		FileWritten,
		ActionForbidden | ApprovalRefused | FileContentTooLarge | InvalidFileWrite | FenceRefusal
	>;
	/** Writes the file's next version, as `approved.input` gives it. */
	readonly replace: <P, F, X>(
		canChange: CanChangeFile<P, F>,
		approved: Approved<P, X, [F], "files.write">,
	) => Effect.Effect<
		FileWritten,
		| ActionForbidden
		| InvalidFileWrite
		| ApprovalRefused
		| ResourceHidden
		| FileStale
		| FileKindFixed
		| FileContentTooLarge
		| FenceRefusal
	>;
	readonly edit: <P, F, X>(
		canChange: CanChangeFile<P, F>,
		approved: Approved<P, X, [F], "files.edit">,
	) => Effect.Effect<
		FileWritten,
		| ActionForbidden
		| ApprovalRefused
		| ResourceHidden
		| FileStale
		| FileEditTextUnmatched
		| FileContentTooLarge
		| FenceRefusal
	>;
}

export class Service extends Context.Service<Service, Interface>()("@sugabots/core/Files") {
	declare readonly [Tier]: "process";
}

export const make = Effect.gen(function* () {
	const operation = yield* serviceOperations<Interface>("Files");
	const blobs = yield* BlobStore.Service;
	const ids = yield* Ids.Service;
	const atVersion = atVersionIn(blobs);

	/** The written file `reach` is about, in the project it was found in. */
	const writtenFileIn = <P, F>(reach: ReachesFile<P, F>) =>
		requireWrittenFile(reach.file.value, reach.project.id);

	const atCurrentVersion = <P, F>(reach: ReachesFile<P, F>) =>
		Effect.flatMap(writtenFileIn(reach), (found) =>
			shownOrHidden(atVersion(found, found.file.currentVersion)),
		);

	const appendVersion = (
		before: FileRow,
		writer: FileWriter,
		change: { baseVersion: number; content: string; title?: string },
	) =>
		withContent(blobs, ids, before.id, before.kind, change.content, (stored) =>
			recordFileWrite(
				writer,
				Effect.gen(function* () {
					const found = yield* requireWrittenFile(before.id, before.projectId, true);
					const number = yield* nextVersion(found, change.baseVersion);
					yield* query((db) =>
						db
							.update(file)
							.set({
								currentVersion: number,
								...(change.title !== undefined && { title: change.title }),
							})
							.where(eq(file.id, found.file.id)),
					);
					yield* insertVersion(found.file.id, number, stored, writer.principal.bot);
					return {
						status: "written" as const,
						fileId: found.file.id,
						kind: found.file.kind,
						title: change.title ?? found.file.title,
						version: number,
					};
				}),
			),
		);

	return Service.of({
		listInProject: (reach) =>
			operation(
				"listInProject",
				Effect.map(
					Effect.all([
						listedWrittenFilesWhere(eq(file.projectId, reach.project.value)),
						listedMessageFilesIn(reach.project.value),
					]),
					([written, attached]) => [...written, ...attached].sort(newestChangeFirst),
				),
			),

		get: (reach) => operation("get", atCurrentVersion(reach)),

		summary: (reach) =>
			operation(
				"summary",
				Effect.map(writtenFileIn(reach), (found) => toListedWrittenFile(found.file, found.creator)),
			),

		versions: (reach) =>
			operation(
				"versions",
				Effect.flatMap(writtenFileIn(reach), (found) => versionsOf(found.file.id)),
			),

		getVersion: (reach, version) =>
			operation(
				"getVersion",
				Effect.gen(function* () {
					const found = yield* writtenFileIn(reach);
					return yield* shownOrHidden(atVersion(found, version));
				}),
			),

		servePage: (reach) =>
			operation(
				"servePage",
				Effect.gen(function* () {
					const found = yield* requireWrittenFile(reach.file.value, reach.project);
					const shown = yield* shownOrHidden(atVersion(found, reach.version));
					return { title: shown.title, html: shown.content };
				}),
			),

		remove: (reach, _canManage) =>
			operation(
				"remove",
				Effect.gen(function* () {
					const found = yield* writtenFileIn(reach);
					// The versions go with it, and the `file_blob_deletion` trigger queues its blobs.
					yield* query((db) => db.delete(file).where(eq(file.id, found.file.id)));
				}),
			),

		listWritten: (reach, _approved) =>
			operation("listWritten", listedWrittenFilesWhere(eq(file.projectId, reach.project.id))),

		readWritten: (reach, _approved) => operation("readWritten", atCurrentVersion(reach)),

		create: (canChange, approved) =>
			operation(
				"create",
				Effect.gen(function* () {
					const input = yield* newWrittenFile(approved.input);
					const writer = yield* fileWriter(approved);
					const chatId = canChange.reach.chat.value;
					if (writer.principal.chat !== chatId)
						return yield* new ActionForbidden({ proof: "CanChangeChat" });
					const replay = yield* replayFileWrite(writer);
					if (replay) return replay;
					return yield* createWrittenFile(
						blobs,
						ids,
						{ botId: writer.principal.bot, chatId, projectId: canChange.reach.project.id },
						input,
						writer,
					);
				}),
			),

		replace: ({ reach }, approved) =>
			operation(
				"replace",
				Effect.gen(function* () {
					const input = yield* writtenFileReplacement(approved.input);
					const writer = yield* fileWriter(approved);
					const found = yield* writtenFileIn(reach);
					const replay = yield* replayFileWrite(writer);
					if (replay) return replay;
					if (input.kind !== undefined && input.kind !== found.file.kind) {
						return yield* new FileKindFixed({ kind: found.file.kind });
					}
					yield* nextVersion(found, input.baseVersion);
					return yield* appendVersion(found.file, writer, input);
				}),
			),

		edit: ({ reach }, approved) =>
			operation(
				"edit",
				Effect.gen(function* () {
					const writer = yield* fileWriter(approved);
					const { input } = approved;
					const found = yield* writtenFileIn(reach);
					const replay = yield* replayFileWrite(writer);
					if (replay) return replay;
					yield* nextVersion(found, input.baseVersion);
					const current = yield* shownOrHidden(atVersion(found, input.baseVersion));
					const matches = current.content.split(input.oldText).length - 1;
					if (input.oldText === "" || matches !== 1)
						return yield* new FileEditTextUnmatched({ matches });
					return yield* appendVersion(found.file, writer, {
						baseVersion: input.baseVersion,
						content: current.content.replace(input.oldText, () => input.newText),
					});
				}),
			),
	});
});

export const layerNoDeps = processLayer(Layer.effect(Service, make));

export const layer = layerNoDeps;

/** The new file a `files.write` call without a file id describes, or what it lacks. */
export const newWrittenFile = (
	input: InputOf<"files.write">,
): Effect.Effect<NewWrittenFile, InvalidFileWrite> =>
	input.kind === undefined || input.title === undefined
		? Effect.fail(new InvalidFileWrite({ missing: "kindAndTitle" }))
		: Effect.succeed({ kind: input.kind, title: input.title, content: input.content });

/** The next version a `files.write` call with a file id describes, or what it lacks. */
export const writtenFileReplacement = (
	input: InputOf<"files.write">,
): Effect.Effect<ReplaceWrittenFile, InvalidFileWrite> =>
	input.baseVersion === undefined
		? Effect.fail(new InvalidFileWrite({ missing: "baseVersion" }))
		: Effect.succeed({
				baseVersion: input.baseVersion,
				content: input.content,
				...(input.title !== undefined && { title: input.title }),
				...(input.kind !== undefined && { kind: input.kind }),
			});

interface NewWrittenFile {
	readonly kind: WrittenFileKind;
	readonly title: string;
	readonly content: string;
}

interface ReplaceWrittenFile {
	readonly baseVersion: number;
	readonly content: string;
	readonly title?: string;
	readonly kind?: WrittenFileKind;
}

interface FileWriter {
	readonly principal: BotPrincipal;
	readonly toolCallId: string;
}

const fileWriter = <P, X, Target>(
	approved: Approved<P, X, [Target], "files.write" | "files.edit">,
): Effect.Effect<FileWriter, ActionForbidden | ApprovalRefused> =>
	Effect.gen(function* () {
		const principal = approved.principal.value;
		if (principal._tag !== "BotForAsker" && principal._tag !== "AutomationRun") {
			return yield* new ActionForbidden({ proof: "CanWriteFileInTurn" });
		}
		const call = approved.call.value;
		if (call.kind !== "toolCall" || !isUuid(call.toolCall)) return yield* new ApprovalRefused();
		return {
			principal,
			toolCallId: call.toolCall,
		};
	});

const fileWriteFence = ({ principal }: FileWriter) =>
	executionFence(principal.turn, principal.executionNumber);

const replayFileWrite = (writer: FileWriter) =>
	replayWrittenFile(fileWriteFence(writer), writer.toolCallId);

const recordFileWrite = <E>(
	writer: FileWriter | undefined,
	write: Effect.Effect<FileWritten, E, Database | Transaction>,
) =>
	writer
		? commitWrittenFile(fileWriteFence(writer), writer.toolCallId, write)
		: transaction(Effect.map(write, (receipt) => ({ receipt, usedContent: true })));

const nextVersion = ({ file }: FoundFile, baseVersion: number) =>
	file.currentVersion === baseVersion
		? Effect.succeed(baseVersion + 1)
		: Effect.fail(new FileStale({ currentVersion: file.currentVersion }));

/** seedWrittenFile creates a file in the chat's project for a scripted showcase or test fixture. */
export const seedWrittenFile = (by: { botId: string; chatId: string }, input: NewWrittenFile) =>
	Effect.gen(function* () {
		const [placed] = yield* query((db) =>
			db
				.select({ projectId: placedChat.projectId })
				.from(placedChat)
				.where(eq(placedChat.id, by.chatId)),
		);
		if (!placed?.projectId) {
			return yield* Effect.die(new Error(`Chat ${by.chatId} is in no project to write a file in`));
		}
		const { fileId, kind, title, version } = yield* createWrittenFile(
			yield* BlobStore.Service,
			yield* Ids.Service,
			{ ...by, projectId: placed.projectId },
			input,
		);
		return { id: fileId, kind, title, version };
	});

const createWrittenFile = (
	blobs: BlobStore.Interface,
	ids: Ids.Interface,
	by: { botId: string; chatId: string; projectId: string },
	input: NewWrittenFile,
	writer?: FileWriter,
) =>
	Effect.flatMap(ids.next, (fileId) =>
		withContent(blobs, ids, fileId, input.kind, input.content, (stored) =>
			recordFileWrite(
				writer,
				Effect.gen(function* () {
					const outsideRun = yield* outsideRunIn(by.chatId);
					const row = yield* query((db) =>
						db
							.insert(file)
							.values({
								id: fileId,
								projectId: by.projectId,
								createdInChatId: by.chatId,
								kind: input.kind,
								title: input.title,
								currentVersion: 1,
								createdByBotId: by.botId,
								outsideRun,
							})
							.returning(),
					).pipe(Effect.flatMap(writtenRow("file")));
					yield* insertVersion(row.id, 1, stored, by.botId);
					return {
						status: "written" as const,
						fileId: row.id,
						kind: row.kind,
						title: row.title,
						version: row.currentVersion,
					};
				}),
			),
		),
	);

/** withContent stages a unique blob and removes it if no version committed with it. */
const withContent = <E, R>(
	blobs: BlobStore.Interface,
	ids: Ids.Interface,
	fileId: string,
	kind: WrittenFileKind,
	content: string,
	record: (
		stored: StoredContent,
	) => Effect.Effect<{ receipt: FileWritten; usedContent: boolean }, E, R>,
) =>
	Effect.gen(function* () {
		if (content.length > MAX_FILE_CONTENT_CHARACTERS) {
			return yield* new FileContentTooLarge({ maxCharacters: MAX_FILE_CONTENT_CHARACTERS });
		}
		const versionId = yield* ids.next;
		const key = versionKey(fileId, versionId);
		const contentType = CONTENT_TYPES[kind];
		const staged = yield* BlobDeletions.stage(key);
		const discard = blobs.delete(key).pipe(Effect.ignore);
		return yield* Effect.uninterruptibleMask((restore) =>
			Effect.gen(function* () {
				const { size } = yield* restore(
					blobs.put(key, {
						stream: Stream.succeed(new TextEncoder().encode(content)),
						contentType,
					}),
				).pipe(
					Effect.orDie,
					Effect.onError(() => discard),
				);
				const { receipt, usedContent } = yield* record({
					versionId,
					contentType,
					size,
					staged,
				}).pipe(Effect.onError(() => discard));
				if (!usedContent) yield* discard;
				return receipt;
			}),
		);
	});

/** A version's content as kept in the blob store. */
interface StoredContent {
	versionId: string;
	contentType: string;
	/** In bytes. */
	size: number;
	/** Deletes the content unless a version records it. */
	staged: BlobDeletions.Staged;
}

const CONTENT_TYPES: Record<WrittenFileKind, string> = {
	markdown: "text/markdown; charset=utf-8",
	html: "text/html; charset=utf-8",
};

/** Under the file's folder, `files/<fileId>`, which the `file_blob_deletion` trigger queues for deletion with the file. */
export function versionKey(fileId: string, versionId: string): BlobStore.Key {
	return BlobStore.key("files", fileId, "versions", versionId);
}

interface FoundFile {
	file: FileRow;
	creator: FileAuthor;
}

/**
 * The outside event that started the run whose chat is `chatId`, if it is
 * one: a file written there is marked with it for good, as a run writes only
 * in its own chat.
 */
const outsideRunIn = (chatId: string) =>
	Effect.map(
		query((db) =>
			db
				.select({ triggerKind: automationRun.triggerKind })
				.from(automationRun)
				.where(eq(automationRun.chatId, chatId))
				.limit(1),
		),
		([run]) =>
			run?.triggerKind === "github" || run?.triggerKind === "webhook" ? run.triggerKind : null,
	);

const authorOf = (row: Pick<BotRow, "id" | "name"> | null): FileAuthor =>
	row ? { botId: row.id, name: row.name } : null;

/** The written file `fileId`, where `scope` holds of it. */
const writtenFileWhere = (
	fileId: string,
	scope: SQL | undefined,
	options: { lock?: boolean } = {},
) =>
	Effect.gen(function* () {
		if (!isUuid(fileId)) return undefined;
		const [row] = yield* query((db) => {
			const select = writtenFilesWithCreator(db)
				.where(and(eq(file.id, fileId), scope))
				.limit(1);
			return options.lock ? select.for("update", { of: file }) : select;
		});
		if (!row) return undefined;
		return { file: row.file, creator: authorOf(row.creator) };
	});

const requireWrittenFile = (fileId: string, projectId: string, lock = false) =>
	writtenFileWhere(fileId, eq(file.projectId, projectId), { lock }).pipe(
		Effect.filterOrFail(
			(found) => found !== undefined,
			() => new ResourceHidden({ resource: "file" }),
		),
	);

/** Files with the bot that made each, for a scope to narrow. */
const writtenFilesWithCreator = (db: Executor) =>
	db
		.select({ file, creator: { id: bot.id, name: bot.name } })
		.from(file)
		.leftJoin(bot, eq(bot.id, file.createdByBotId));

const listedWrittenFilesWhere = (scope: SQL) =>
	Effect.map(
		query((db) => writtenFilesWithCreator(db).where(scope).orderBy(desc(file.updatedAt))),
		(rows) => rows.map((row) => toListedWrittenFile(row.file, authorOf(row.creator))),
	);

/**
 * The files on messages in the project's chats that members can open from a
 * list: sent attachments and bots' attachments, in a chat itself rather than
 * in a run listed in one, as only a chat's files are served.
 */
const listedMessageFilesIn = (projectId: string) =>
	Effect.map(
		query((db) =>
			db
				.select({ file: chatFile, botName: bot.name, uploaderName: member.name })
				.from(chatFile)
				.innerJoin(placedChat, eq(placedChat.id, chatFile.chatId))
				.innerJoin(message, eq(message.id, chatFile.messageId))
				.leftJoin(bot, eq(bot.id, message.authorBotId))
				.leftJoin(member, eq(member.id, chatFile.uploaderId))
				.where(and(eq(placedChat.projectId, projectId), eq(placedChat.rootChatId, chatFile.chatId)))
				.orderBy(desc(chatFile.updatedAt)),
		),
		(rows) =>
			rows.map(({ file, botName, uploaderName }) =>
				toListedMessageFile(file, file.kind === "attachment" ? uploaderName : botName),
			),
	);

/** By `updatedAt`, which every listed file gives as an ISO time in UTC, so its text sorts as its time does. */
const newestChangeFirst = (a: ListedFile, b: ListedFile) => b.updatedAt.localeCompare(a.updatedAt);

const toListedMessageFile = (row: ChatFileRow, author: string | null): ListedMessageFile => ({
	id: row.id,
	chatId: row.chatId,
	kind: row.kind,
	name: row.name,
	contentType: row.contentType,
	size: row.size,
	author,
	createdAt: row.createdAt.toISOString(),
	updatedAt: row.updatedAt.toISOString(),
});

/** Versions with the bot that wrote each, for a condition to narrow. */
const versionsWithAuthor = (db: Executor) =>
	db
		.select({ version: fileVersion, author: { id: bot.id, name: bot.name } })
		.from(fileVersion)
		.leftJoin(bot, eq(bot.id, fileVersion.authorBotId));

const versionsOf = (fileId: string) =>
	Effect.map(
		query((db) =>
			versionsWithAuthor(db)
				.where(eq(fileVersion.fileId, fileId))
				.orderBy(desc(fileVersion.number)),
		),
		(rows) => rows.map((row) => toListedFileVersion(row.version, authorOf(row.author))),
	);

const versionRow = (fileId: string, number: number) =>
	Effect.map(
		query((db) =>
			versionsWithAuthor(db)
				.where(and(eq(fileVersion.fileId, fileId), eq(fileVersion.number, number)))
				.limit(1),
		),
		([row]) => row && { ...row.version, author: authorOf(row.author) },
	);

/** The file as of version `number`, or `undefined` when it has no such version. */
const atVersionIn = (blobs: BlobStore.Interface) => (found: FoundFile, number: number) =>
	Effect.gen(function* () {
		const version = yield* versionRow(found.file.id, number);
		if (!version) return undefined;
		// A row is never without its blob, as a write puts the blob first. A store
		// that can't be reached is an infrastructure fault, which a member's
		// request answers as a server error and a bot's tool as a failed call.
		const stored = yield* blobs.get(versionKey(found.file.id, version.id)).pipe(Effect.orDie);
		const content = yield* Stream.mkString(Stream.decodeText(stored.stream)).pipe(Effect.orDie);
		return toWrittenFile(found, version, version.author, content);
	});

const shownOrHidden = <E, R>(shown: Effect.Effect<WrittenFile | undefined, E, R>) =>
	shown.pipe(
		Effect.filterOrFail(
			(written) => written !== undefined,
			() => new ResourceHidden({ resource: "file" }),
		),
	);

/** Records the stored content as the file's version `number`, keeping it from its staged deletion. */
const insertVersion = (
	fileId: string,
	number: number,
	{ versionId, contentType, size, staged }: StoredContent,
	botId: string,
) =>
	Effect.andThen(
		query((db) =>
			db.insert(fileVersion).values({
				id: versionId,
				fileId,
				number,
				contentType,
				size,
				authorBotId: botId,
			}),
		),
		BlobDeletions.keepStaged(staged),
	);

const toListedWrittenFile = (row: FileRow, creator: FileAuthor): ListedWrittenFile => ({
	id: row.id,
	chatId: row.createdInChatId,
	kind: row.kind,
	title: row.title,
	version: row.currentVersion,
	createdBy: creator,
	createdAt: row.createdAt.toISOString(),
	updatedAt: row.updatedAt.toISOString(),
});

const toListedFileVersion = (row: FileVersionRow, author: FileAuthor): ListedFileVersion => ({
	number: row.number,
	author,
	createdAt: row.createdAt.toISOString(),
});

const toWrittenFile = (
	found: FoundFile,
	version: FileVersionRow,
	author: FileAuthor,
	content: string,
): WrittenFile => ({
	...toListedWrittenFile(found.file, found.creator),
	...(found.file.outsideRun && { outsideRun: found.file.outsideRun }),
	content,
	shownVersion: toListedFileVersion(version, author),
});
