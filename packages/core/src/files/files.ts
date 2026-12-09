export * as Files from "./files.ts";

import {
	type FileAuthor,
	type FileWriteOutcome,
	isEditedLive,
	isRichTextFile,
	type ListedFile,
	type ListedFileVersion,
	type ListedMessageFile,
	type ListedWrittenFile,
	MAX_FILE_CONTENT_CHARACTERS,
	type RichTextFileKind,
	UNTITLED_FILE_NAMES,
	type WrittenFile,
	type WrittenFileKind,
} from "@sugabots/contracts";
import { deckFromHtml, htmlOfDeck, readDeckHtml } from "@sugabots/contracts/deck-html";
import { readDesignSystem } from "@sugabots/contracts/design-system";
import type { ChatFileNotFound } from "@sugabots/contracts/errors/chat-reads";
import type { FileTooLarge } from "@sugabots/contracts/errors/chats";
import {
	BoardChangeRefused,
	DeckHtmlRefused,
	FileContentTooLarge,
	FileEditTextUnmatched,
	type FileImageNotOfType,
	type FileImagesFull,
	FileKindFixed,
	FileStale,
	InvalidFileWrite,
	type LiveDocumentUnreadable,
	type SuggestionBlocked,
} from "@sugabots/contracts/errors/files";
import {
	ActionForbidden,
	ApprovalRefused,
	ResourceHidden,
} from "@sugabots/contracts/errors/proofs";
import {
	fileNameFromHeading,
	liveDocumentFromText,
	readLiveDocumentText,
} from "@sugabots/contracts/live-document-text";
import type { InputOf } from "@sugabots/contracts/operations";
import { DECK_STYLES } from "@sugabots/contracts/operations/files";
import { and, desc, eq, inArray, type SQL } from "drizzle-orm";
import { Context, Effect, Layer, Schema, SchemaIssue, Stream } from "effect";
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
import { EventOutbox } from "../database/events/outbox.ts";
import {
	automationRun,
	type BotRow,
	bot,
	type ChatFileRow,
	chatFile,
	type FileRow,
	type FileVersionRow,
	file,
	fileEditRequest,
	fileVersion,
	member,
	message,
	placedChat,
} from "../database/schema.ts";
import { Ids, isUuid } from "../ids/ids.ts";
import type { BotPrincipal } from "../principal.ts";
import type { Approved, BoardOperation } from "../proofs/approved.ts";
import type { CanChangeFile } from "../proofs/can-change-file.ts";
import type { CanEditFile } from "../proofs/can-edit-file.ts";
import type { CanManageChats } from "../proofs/chat-permissions.ts";
import type { IsMember } from "../proofs/is-member.ts";
import { type CanChangeChat, changesIn } from "../proofs/project-permissions.ts";
import type { ReachesChat } from "../proofs/reaches-chat.ts";
import type { ReachesFile } from "../proofs/reaches-file.ts";
import type { ReachesPage } from "../proofs/reaches-page.ts";
import type { ReachesProject } from "../proofs/reaches-project.ts";
import { reachNarrowed } from "../streams/reach-changes.ts";
import { processLayer, Tier } from "../tiers.ts";
import { readArtboardHtml, servedArtboard } from "./boards/artboard-html.ts";
import { designSystemStyle } from "./boards/design-system.ts";
import { FileImages } from "./images.ts";
import {
	addsMalformedSlideImage,
	readHtml,
	slideImageReplacementParts,
} from "./live-documents/html-reader.ts";
import { LiveDocuments } from "./live-documents/live-documents.ts";
import { contentRevision, versionContent, versionKey } from "./versions.ts";

/**
 * Written files belong to a project. Its Files list also includes files
 * attached to messages in its chats. Deleting a written file takes managing
 * the chats of its project.
 *
 * A deck's HTML is read when a bot writes it and kept as the deck it reads
 * as (see `deck-html.ts`), refused with `DeckHtmlRefused` when it says
 * nothing or can't be read whole; a deck's change that leaves it reading as
 * it does changes nothing, as a live document's does.
 *
 * A file members edit live that one of them has opened has a live document
 * (see `live-documents.ts`), which a bot's file tools read and change in
 * place of its last version: a change is made there, and the version it
 * writes is the live document's text after it, members' edits included. A
 * change made in the turn answering an edit request waits there as a
 * suggestion instead, and one that leaves the document reading as it did
 * changes nothing; neither writes a version.
 */
export interface Interface {
	readonly createInProject: <P, J>(
		reach: ReachesProject<P, J>,
		member: IsMember<P>,
		kind: RichTextFileKind,
	) => Effect.Effect<{ fileId: string }, ActionForbidden>;
	readonly rename: <P, F>(
		edit: CanEditFile<P, F>,
		title: string,
	) => Effect.Effect<void, ResourceHidden>;
	/**
	 * The written files in the project `reach` is about, and those attached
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
	/** The written file at its current version, or as its live document holds it when it has one. */
	readonly readWritten: <P, F, X>(
		reach: ReachesFile<P, F>,
		approved: Approved<P, X, [F], "files.readWritten">,
	) => Effect.Effect<WrittenFile & { revision: string }, ResourceHidden | LiveDocumentUnreadable>;
	/** Writes the new file `approved.input` describes. */
	readonly create: <P, C, X>(
		canChange: CanChangeChat<P, C>,
		approved: Approved<P, X, [C], "files.write">,
	) => Effect.Effect<
		FileWriteOutcome,
		| ActionForbidden
		| ApprovalRefused
		| FileContentTooLarge
		| InvalidFileWrite
		| DeckHtmlRefused
		| FenceRefusal
	>;
	/** Writes the file's next version, as `approved.input` gives it. */
	readonly replace: <P, F, X>(
		canChange: CanChangeFile<P, F>,
		approved: Approved<P, X, [F], "files.write">,
	) => Effect.Effect<
		FileWriteOutcome,
		| ActionForbidden
		| InvalidFileWrite
		| ApprovalRefused
		| ResourceHidden
		| FileStale
		| BoardChangeRefused
		| FileKindFixed
		| FileContentTooLarge
		| FileTooLarge
		| DeckHtmlRefused
		| FenceRefusal
		| LiveRefusal
	>;
	/** Replaces the one place `oldText` appears in the file with `newText`, as its next version. */
	readonly edit: <P, F, X>(
		canChange: CanChangeFile<P, F>,
		approved: Approved<P, X, [F], "files.edit">,
	) => Effect.Effect<
		FileWriteOutcome,
		| ActionForbidden
		| ApprovalRefused
		| ResourceHidden
		| FileStale
		| BoardChangeRefused
		| InvalidFileWrite
		| FileEditTextUnmatched
		| ChatFileNotFound
		| FileTooLarge
		| FileImageNotOfType
		| FileImagesFull
		| FileContentTooLarge
		| DeckHtmlRefused
		| FenceRefusal
		| LiveRefusal
	>;
}

/** Why a change to a live document was refused, none of it made (see `LiveDocuments.rewrite`). */
type LiveRefusal = SuggestionBlocked | DeckHtmlRefused | LiveDocumentUnreadable;

export class Service extends Context.Service<Service, Interface>()("@sugabots/core/Files") {
	declare readonly [Tier]: "process";
}

export const make = Effect.gen(function* () {
	const operation = yield* serviceOperations<Interface>("Files");
	const blobs = yield* BlobStore.Service;
	const ids = yield* Ids.Service;
	const live = yield* LiveDocuments.Service;
	const images = yield* FileImages.Service;
	const outbox = yield* EventOutbox.Service;
	const atVersion = atVersionIn(blobs);

	/** The written file `reach` is about, in the project it was found in. */
	const writtenFileIn = <P, F>(reach: ReachesFile<P, F>) =>
		requireWrittenFile(reach.file.value, reach.project.id);

	const readVersion = <P, F>(reach: ReachesFile<P, F>, number?: number) =>
		Effect.gen(function* () {
			const found = yield* writtenFileIn(reach);
			const shown = yield* shownOrHidden(atVersion(found, number ?? found.file.currentVersion));
			const viewer = reach.principal.value;
			if (
				shown.chatId !== null ||
				viewer._tag !== "MemberSession" ||
				!isRichTextFile(shown) ||
				shown.shownVersion.number !== shown.version
			)
				return shown;
			const [last] = yield* query((db) =>
				db
					.select({ lastEditChatId: placedChat.id })
					.from(fileEditRequest)
					.innerJoin(message, eq(message.id, fileEditRequest.messageId))
					.innerJoin(placedChat, eq(placedChat.id, message.chatId))
					.where(
						and(
							eq(fileEditRequest.fileId, shown.id),
							eq(message.authorMemberId, viewer.member),
							inArray(placedChat.kind, ["project_chat", "run"]),
							eq(placedChat.projectId, reach.project.id),
						),
					)
					.orderBy(desc(message.createdAt), desc(message.id))
					.limit(1),
			);
			return { ...shown, ...last };
		});

	const changeFile = <P, F, X, E>(
		canChange: CanChangeFile<P, F>,
		approved: Approved<P, X, [F], "files.write" | "files.edit">,
		change: LiveChange<E>,
	) =>
		reviseWrittenFile(blobs, ids, canChange, approved, (row, currentVersion) =>
			Effect.gen(function* () {
				if (row.kind === "board")
					return yield* new BoardChangeRefused({ reason: "Change a board through its artboards." });
				const wrongKind = change.wrongKind?.(row.kind);
				if (wrongKind) return yield* Effect.fail(wrongKind);
				if (row.currentVersion !== change.baseVersion)
					return yield* new FileStale({ currentVersion: row.currentVersion });
				const prepare = (
					text: string,
				): Effect.Effect<LiveDocuments.PreparedRewrite<E>, E | FileStale> =>
					change.baseRevision !== undefined && contentRevision(text) !== change.baseRevision
						? Effect.fail(new FileStale({ currentVersion: row.currentVersion }))
						: change.prepare(row.kind, text);
				const renaming = change.title !== undefined && change.title !== row.title;
				let text: string;
				let pictureNote: string | undefined;
				let keepVersionImages: Effect.Effect<void, E> = Effect.void;
				const liveKind = isRichTextFile(row) ? row.kind : undefined;
				const rewritten = liveKind
					? yield* live.rewrite(canChange, approved, prepare, renaming)
					: undefined;
				if (rewritten && liveKind) {
					pictureNote = embeddedPicturesNote(rewritten.embeddedPictureAltTexts);
					if (rewritten.outcome === "suggested") {
						const note = SUGGESTED_NOTES[liveKind];
						return {
							status: "suggested" as const,
							note: pictureNote ? `${pictureNote} ${note}` : note,
						};
					}
					if (rewritten.outcome === "unchanged" && !renaming) {
						return { status: "unchanged" as const, note: UNCHANGED_NOTES[liveKind] };
					}
					text = rewritten.text;
				} else {
					const current = yield* currentVersion;
					const prepared = yield* prepare(current.content);
					text = yield* versionTextOf(row.kind, prepared.content, current.content);
					if (row.kind === "slides" && !renaming && current.content === text)
						return { status: "unchanged" as const, note: UNCHANGED_NOTES.slides };
					keepVersionImages = prepared.keepImages;
					pictureNote = embeddedPicturesNote(prepared.embeddedPictureAltTexts);
				}
				if (text.length > MAX_FILE_CONTENT_CHARACTERS)
					return yield* new FileContentTooLarge({ maxCharacters: MAX_FILE_CONTENT_CHARACTERS });
				yield* keepVersionImages;
				const titleFollowsContent = row.titleFollowsContent && !renaming;
				const title =
					titleFollowsContent && liveKind
						? fileNameFromHeading(liveDocumentFromText(liveKind, text, readHtml))
						: (change.title ?? row.title);
				if (liveKind && title !== row.title) yield* live.notifyNameChanged(row.id, title);
				return { text, title, titleFollowsContent, note: pictureNote };
			}),
		);
	return Service.of({
		createInProject: (reach, member, kind) =>
			operation(
				"createInProject",
				Effect.gen(function* () {
					if (!changesIn(reach.as, reach.facts))
						return yield* new ActionForbidden({ proof: "CanEditFile" });
					const content = kind === "slides" ? htmlOfDeck(deckFromHtml("", readHtml)) : "# ";
					const result = yield* createWrittenFile(
						blobs,
						ids,
						{
							projectId: reach.project.value,
							memberId: member.member,
						},
						{ kind, title: UNTITLED_FILE_NAMES[kind], content },
					).pipe(Effect.orDie);
					if (result.status !== "written")
						return yield* Effect.die(
							new Error("Creating a project file must write its first version"),
						);
					return { fileId: result.fileId };
				}),
			),
		rename: ({ reach }, title) =>
			operation(
				"rename",
				transaction(
					Effect.gen(function* () {
						const { file: current } = yield* requireWrittenFile(
							reach.file.value,
							reach.project.id,
							true,
						);
						if (current.title === title && !current.titleFollowsContent) return;
						yield* query((db) =>
							db
								.update(file)
								.set({ title, titleFollowsContent: false })
								.where(eq(file.id, current.id)),
						);
						if (current.title !== title) yield* live.notifyNameChanged(current.id, title);
					}),
				),
			),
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

		get: (reach) => operation("get", readVersion(reach)),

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

		getVersion: (reach, version) => operation("getVersion", readVersion(reach, version)),

		servePage: (reach) =>
			operation(
				"servePage",
				Effect.gen(function* () {
					const found = yield* requireWrittenFile(reach.file.value, reach.project);
					if ("revision" in reach.target) {
						return {
							title: found.file.title,
							html: servedArtboard(
								yield* readArtboardHtml(blobs, reach.file.value, reach.target.revision),
								reach.target.mode,
								undefined,
								yield* designSystemStyle(blobs, reach.project, reach.target.designSystem),
							),
						};
					}
					const shown = yield* shownOrHidden(atVersion(found, reach.target.version));
					return { title: shown.title, html: shown.content };
				}),
			),

		remove: (reach, _canManage) =>
			operation(
				"remove",
				transaction(
					Effect.gen(function* () {
						const found = yield* writtenFileIn(reach);
						// The versions go with it, and the `file_blob_deletion` trigger queues its blobs.
						yield* query((db) => db.delete(file).where(eq(file.id, found.file.id)));
						yield* outbox.publish([reachNarrowed(reach.workspace)]);
					}),
				),
			),

		listWritten: (reach, _approved) =>
			operation("listWritten", listedWrittenFilesWhere(eq(file.projectId, reach.project.id))),

		readWritten: (reach, approved) =>
			operation(
				"readWritten",
				Effect.gen(function* () {
					const found = yield* writtenFileIn(reach);
					const requestedVersion = approved.input.version;
					const version = yield* versionRow(
						found.file.id,
						requestedVersion ?? found.file.currentVersion,
					);
					if (!version) return yield* new ResourceHidden({ resource: "file" });
					const liveText =
						requestedVersion === undefined && isEditedLive(found.file)
							? yield* live.textForBots(reach)
							: undefined;
					const content = liveText ?? (yield* versionContent(blobs, found.file.id, version.id));
					return {
						...toWrittenFile(found, version, version.author, content),
						revision: contentRevision(content),
					};
				}),
			),

		create: (canChange, approved) =>
			operation(
				"create",
				createFileInChat(blobs, ids, canChange, approved, newWrittenFile(approved.input)),
			),

		replace: (canChange, approved) =>
			operation(
				"replace",
				Effect.gen(function* () {
					const input = yield* writtenFileReplacement(approved.input);
					return yield* changeFile(canChange, approved, {
						baseVersion: input.baseVersion,
						baseRevision: input.baseRevision,
						title: input.title,
						prepare: () =>
							Effect.succeed({
								content: input.content,
								keepImages: Effect.void,
								embeddedPictureAltTexts: [],
							}),
						wrongKind: (kind) =>
							input.kind !== undefined && input.kind !== kind
								? new FileKindFixed({ kind })
								: undefined,
					});
				}),
			),
		edit: (canChange, approved) =>
			operation(
				"edit",
				changeFile(canChange, approved, {
					baseVersion: approved.input.baseVersion,
					prepare: (kind, text) =>
						prepareEditText(images, ids.random, canChange, kind, approved.input, text),
				}),
			),
	});
});

export const layerNoDeps = processLayer(Layer.effect(Service, make));

/**
 * With the live documents its file tools change. Layers are built once per
 * reference, so this is the one the operations share with the rest of the
 * process (see `operations/layer.ts`).
 */
export const layer = layerNoDeps.pipe(Layer.provide([LiveDocuments.layer, FileImages.layer]));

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
		: input.baseRevision === undefined
			? Effect.fail(new InvalidFileWrite({ missing: "baseRevision" }))
			: Effect.succeed({
					baseRevision: input.baseRevision,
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
	readonly baseRevision: string;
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
	approved: Approved<P, X, [Target], WriteOperation>,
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
	write: Effect.Effect<FileWriteOutcome, E, Database | Transaction>,
) =>
	writer
		? commitWrittenFile(fileWriteFence(writer), writer.toolCallId, write)
		: transaction(Effect.map(write, (receipt) => ({ receipt, usedContent: true })));

/** Creates version one in the writing bot’s chat project and records its tool-call receipt. */
export const createFileInChat = <P, C, X, E>(
	blobs: BlobStore.Interface,
	ids: Ids.Interface,
	canChange: CanChangeChat<P, C>,
	approved: Approved<P, X, [C], "files.write" | "boards.create">,
	input: Effect.Effect<NewWrittenFile, E, Database>,
) =>
	Effect.gen(function* () {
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
			yield* input,
			writer,
		);
	});

type WriteOperation = "files.write" | "files.edit" | Exclude<BoardOperation, "boards.read">;

/** The next version's text and title, with what the written outcome tells the model beyond them. */
type PreparedVersion = {
	text: string;
	title: string;
	titleFollowsContent: boolean;
	note?: string | undefined;
	artboard?: { id: string; revision: string } | undefined;
};

/** Prepares a change under the file row lock and commits its version and receipt together. */
export const reviseWrittenFile = <P, F, X, E>(
	blobs: BlobStore.Interface,
	ids: Ids.Interface,
	canChange: CanChangeFile<P, F>,
	approved: Approved<P, X, [F], Exclude<WriteOperation, "boards.create">>,
	prepare: (
		row: FileRow,
		current: Effect.Effect<WrittenFile, ResourceHidden, Database>,
	) => Effect.Effect<
		PreparedVersion | Exclude<FileWriteOutcome, { status: "written" }>,
		E,
		Database | Transaction
	>,
) =>
	Effect.gen(function* () {
		const writer = yield* fileWriter(approved);
		const replay = yield* replayFileWrite(writer);
		if (replay) return replay;
		const id = canChange.reach.file.value;
		const versionId = yield* ids.next;
		const key = versionKey(id, versionId);
		const staged = yield* BlobDeletions.stage(key);
		const write = Effect.fnUntraced(function* (store: StoreContent) {
			const found = yield* requireWrittenFile(id, canChange.reach.project.id, true);
			const row = found.file;
			const prepared = yield* prepare(
				row,
				shownOrHidden(atVersionIn(blobs)(found, row.currentVersion)),
			);
			if ("status" in prepared) return prepared;
			const { text, title, titleFollowsContent, note, artboard } = prepared;
			if (text.length > MAX_FILE_CONTENT_CHARACTERS)
				return yield* new FileContentTooLarge({ maxCharacters: MAX_FILE_CONTENT_CHARACTERS });
			const number = row.currentVersion + 1;
			const contentType = CONTENT_TYPES[row.kind];
			const { size } = yield* store(contentType, text);
			yield* query((db) =>
				db
					.update(file)
					.set({ title, titleFollowsContent, currentVersion: number })
					.where(eq(file.id, id)),
			);
			yield* insertVersion(
				id,
				number,
				{ versionId, contentType, size, staged },
				{ botId: writer.principal.bot },
			);
			return {
				status: "written" as const,
				fileId: id,
				kind: row.kind,
				title,
				version: number,
				...(note ? { note } : {}),
				...(artboard ? { artboard } : {}),
			};
		});
		return yield* storeAndRecord(blobs, key, (store) => recordFileWrite(writer, write(store)));
	});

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
		const written = yield* createWrittenFile(
			yield* BlobStore.Service,
			yield* Ids.Service,
			{ ...by, projectId: placed.projectId },
			input,
		);
		// A seed has no call whose receipt it could find instead, so it always writes.
		if (written.status !== "written") return yield* Effect.die(new Error("A seed wrote no file"));
		const { fileId, kind, title, version } = written;
		return { id: fileId, kind, title, version };
	});

const createWrittenFile = (
	blobs: BlobStore.Interface,
	ids: Ids.Interface,
	by:
		| { botId: string; chatId: string; projectId: string }
		| { memberId: string; projectId: string },
	input: NewWrittenFile,
	writer?: FileWriter,
) =>
	Effect.gen(function* () {
		const text = yield* versionTextOf(input.kind, input.content);
		const fileId = yield* ids.next;
		return yield* withContent(blobs, ids, fileId, input.kind, text, (stored) =>
			recordFileWrite(
				writer,
				Effect.gen(function* () {
					const origin =
						"chatId" in by
							? {
									createdInChatId: by.chatId,
									createdByBotId: by.botId,
									outsideRun: yield* outsideRunIn(by.chatId),
								}
							: { createdByMemberId: by.memberId, titleFollowsContent: true };
					const row = yield* query((db) =>
						db
							.insert(file)
							.values({
								id: fileId,
								projectId: by.projectId,
								...origin,
								kind: input.kind,
								title: input.title,
								currentVersion: 1,
							})
							.returning(),
					).pipe(Effect.flatMap(writtenRow("file")));
					yield* insertVersion(row.id, 1, stored, by);
					return {
						status: "written" as const,
						fileId: row.id,
						kind: row.kind,
						title: row.title,
						version: row.currentVersion,
					};
				}),
			),
		);
	});

/** withContent stages a unique blob and removes it if no version committed with it. */
const withContent = <E, R>(
	blobs: BlobStore.Interface,
	ids: Ids.Interface,
	fileId: string,
	kind: WrittenFileKind,
	content: VersionText,
	record: (
		stored: StoredContent,
	) => Effect.Effect<{ receipt: FileWriteOutcome; usedContent: boolean }, E, R>,
) =>
	Effect.gen(function* () {
		if (content.length > MAX_FILE_CONTENT_CHARACTERS) {
			return yield* new FileContentTooLarge({ maxCharacters: MAX_FILE_CONTENT_CHARACTERS });
		}
		const versionId = yield* ids.next;
		const key = versionKey(fileId, versionId);
		const contentType = CONTENT_TYPES[kind];
		const staged = yield* BlobDeletions.stage(key);
		return yield* storeAndRecord(blobs, key, (store) =>
			Effect.flatMap(store(contentType, content), ({ size }) =>
				record({ versionId, contentType, size, staged }),
			),
		);
	});

/** Stores a version's content under the key `storeAndRecord` was given. */
type StoreContent = (contentType: string, content: string) => Effect.Effect<{ size: number }>;

/**
 * Runs `write`, which stores a version's content with the `store` it is
 * given and records the version, and deletes the content unless `write`
 * succeeds having used it. Only `store` can be interrupted: once the content
 * is stored, `write` runs to its end, so an interrupt that arrives while its
 * transaction commits can't delete content the committed version holds.
 */
const storeAndRecord = <A, E, R>(
	blobs: BlobStore.Interface,
	key: BlobStore.Key,
	write: (store: StoreContent) => Effect.Effect<{ receipt: A; usedContent: boolean }, E, R>,
): Effect.Effect<A, E, R> => {
	const discard = blobs.delete(key).pipe(Effect.ignore);
	return Effect.uninterruptibleMask((restore) =>
		Effect.gen(function* () {
			const { receipt, usedContent } = yield* write((contentType, content) =>
				restore(
					blobs.put(key, {
						stream: Stream.succeed(new TextEncoder().encode(content)),
						contentType,
					}),
				).pipe(Effect.orDie),
			);
			if (!usedContent) yield* discard;
			return receipt;
		}).pipe(Effect.onError(() => discard)),
	);
};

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
	board: "application/json",
	"design-system": "application/json",
	markdown: "text/markdown; charset=utf-8",
	slides: "text/html; charset=utf-8",
	html: "text/html; charset=utf-8",
};

declare const versionTextMade: unique symbol;

/**
 * The text a version of a file a bot wrote keeps: a deck's HTML as
 * `htmlOfDeck` writes it, so that it is what the deck opens as, or a
 * markdown file's or a page's text as it was written. Only `versionTextOf`,
 * which reads what a bot wrote, makes one for a file nobody has opened live,
 * so a deck's HTML is never kept as a bot wrote it.
 */
type VersionText = string & { readonly [versionTextMade]: true };

/**
 * `content`, as a bot wrote it for a file of `kind`, as the text a version
 * keeps: a deck's HTML read and written again as `htmlOfDeck` writes it, and
 * a markdown file's or a page's as it is. Fails with `DeckHtmlRefused` for a
 * deck's HTML that says nothing or can't be read whole, which would make the
 * deck empty or lose some of it. A design system keeps its original JSON text
 * after its guidelines and tokens validate.
 */
function versionTextOf(
	kind: WrittenFileKind,
	content: string,
	previous?: string,
): Effect.Effect<VersionText, DeckHtmlRefused | InvalidFileWrite> {
	if (kind === "design-system")
		return readDesignSystem(content).pipe(
			Effect.as(content as VersionText),
			Effect.mapError((error) => {
				const path = SchemaIssue.makeFormatterStandardSchemaV1()(error.issue).issues[0]?.path;
				const section = path?.[1];
				return new InvalidFileWrite({
					missing: "validDesignSystem",
					...(Schema.is(InvalidFileWrite.fields.section)(section) ? { section } : {}),
				});
			}),
		);
	if (kind !== "slides") return Effect.succeed(content as VersionText);
	const reading = readDeckHtml(content, readHtml);
	switch (reading.outcome) {
		case "deck":
			if (
				addsMalformedSlideImage(reading.deck, () => {
					if (previous === undefined) return undefined;
					const prior = readDeckHtml(previous, readHtml);
					return prior.outcome === "deck" ? prior.deck : undefined;
				})
			)
				return Effect.fail(new DeckHtmlRefused({ reason: "imagePlacement" }));
			return Effect.succeed(htmlOfDeck(reading.deck) as VersionText);
		case "nothing":
			return Effect.fail(new DeckHtmlRefused({ reason: "saysNothing" }));
		case "unreadable":
			return Effect.fail(new DeckHtmlRefused({ reason: reading.reason }));
	}
}

/** A bot's change to a live document, as its call asks for it. */
interface LiveChange<E> {
	readonly wrongKind?: (kind: WrittenFileKind) => E | undefined;
	readonly baseRevision?: string;
	/** The version the change is based on, which must still be the file's current one. */
	readonly baseVersion: number;
	readonly prepare: (
		kind: WrittenFileKind,
		text: string,
	) => Effect.Effect<LiveDocuments.PreparedRewrite<E>, E>;
	/** The file's new title, written with the version. */
	readonly title?: string | undefined;
}

/** What a bot is told when its change waits in a live document as a suggestion. */
const SUGGESTED_NOTES: Record<RichTextFileKind, string> = {
	markdown:
		"This change answers an edit request, so all of it waits in the file as one suggestion, which takes effect once a member accepts it and is dropped if they undo it; until then file_read gives the file as it was. Say that you suggested it; don't make the change again.",
	slides:
		"This change answers an edit request, so all of it waits in the deck as one suggestion, its words and how the deck looks alike, which takes effect once a member accepts it and is dropped if they undo it; until then file_read gives the deck as it was. Say that you suggested it; don't make the change again.",
};

/**
 * What a bot is told when its change leaves a file reading as it did: a live
 * document, or a deck, whose HTML is kept in one form whether it is live or
 * not, and keeps only some of what CSS says.
 */
const UNCHANGED_NOTES: Record<RichTextFileKind, string> = {
	markdown:
		"That leaves the file reading as it does already, so nothing was changed and no version was written.",
	slides: `Nothing that changes is something a deck keeps, so the deck is as it was and no version was written. Of CSS a deck keeps only ${DECK_STYLES}. Say so if it matters, rather than writing it again.`,
};

const ALT_TEXT_LIST = new Intl.ListFormat("en");

/**
 * What a bot is told of the pictures its edit embedded, by their alt text,
 * or nothing when it embedded none. A bot reads a suggested change back as
 * the file was, so this is how it knows the pictures went in.
 */
function embeddedPicturesNote(altTexts: readonly string[]): string | undefined {
	if (altTexts.length === 0) return undefined;
	const pictures = altTexts.length === 1 ? "1 picture" : `${altTexts.length} pictures`;
	const descriptions = ALT_TEXT_LIST.format(altTexts.map((alt) => JSON.stringify(alt)));
	return `Embedded ${pictures}, with alt text ${descriptions}.`;
}

/**
 * prepareEditText replaces oldText and defers storing pictures until the edit validates.
 * Each placement is written with a marker of its own and found by it when the text is read
 * back, because an address can't tell placements apart: the file may already hold the same
 * picture, and one attachment can be placed twice, as in a paragraph and as literal text in
 * code. Only placements that read back as images are reported. A deck requires every
 * placement to read back as an image.
 */
const prepareEditText = <P, F>(
	images: FileImages.Interface,
	randomId: Ids.Interface["random"],
	canChange: CanChangeFile<P, F>,
	kind: WrittenFileKind,
	{ oldText, newText }: InputOf<"files.edit">,
	text: string,
) =>
	Effect.gen(function* () {
		const start = text.indexOf(oldText);
		if (start === -1) return yield* new FileEditTextUnmatched({ matches: 0 });
		if (text.includes(oldText, start + oldText.length))
			return yield* new FileEditTextUnmatched({ matches: text.split(oldText).length - 1 });
		const prefix = text.slice(0, start);
		const suffix = text.slice(start + oldText.length);
		const replacementParts =
			typeof newText !== "string"
				? [prefix, ...newText, suffix]
				: kind === "slides"
					? slideImageReplacementParts(prefix, newText, suffix)
					: prefix + newText + suffix;
		if (replacementParts === undefined)
			return yield* new DeckHtmlRefused({ reason: "imagePlacement" });
		if (typeof replacementParts === "string")
			return { content: replacementParts, keepImages: Effect.void, embeddedPictureAltTexts: [] };
		const prepared = yield* images.prepareAttachments(canChange, replacementParts);
		const placements: { marker: string; address: string; alt: string }[] = [];
		const parts: string[] = [];
		for (const part of prepared.parts) {
			if (typeof part === "string") {
				parts.push(part);
				continue;
			}
			const marker = `file-edit-image-${yield* randomId}`;
			placements.push({ marker, ...part });
			parts.push(imageMarkup(kind, marker, part.alt));
		}
		let content = parts.join("");
		const imageSources = new Set<string>();
		if (placements.length && (kind === "markdown" || kind === "slides")) {
			const reading = readLiveDocumentText(kind, content, readHtml);
			if (reading.outcome === "read")
				reading.document.descendants((node) => {
					if (node.type.name === "image") imageSources.add(node.attrs.src);
				});
		}
		const embeddedPictureAltTexts: string[] = [];
		for (const { marker, address, alt } of placements) {
			if (imageSources.has(marker)) embeddedPictureAltTexts.push(alt);
			else if (kind === "slides") return yield* new DeckHtmlRefused({ reason: "imagePlacement" });
			content = content.replace(marker, address);
		}
		return { content, keepImages: prepared.keep, embeddedPictureAltTexts };
	});

function imageMarkup(kind: WrittenFileKind, address: string, description: string) {
	const alt = description.replace(/[\r\n]+/g, " ");
	if (kind === "markdown") {
		const escaped = alt.replaceAll("\\", "\\\\").replaceAll("[", "\\[").replaceAll("]", "\\]");
		return `![${escaped}](${address})`;
	}
	const escaped = alt
		.replaceAll("&", "&amp;")
		.replaceAll('"', "&quot;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;");
	return `<img data-address="${address}" alt="${escaped}">`;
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

function authorOf(
	bot: Pick<BotRow, "id" | "name"> | null,
	member: { id: string; name: string } | null,
): FileAuthor {
	if (member) return { memberId: member.id, name: member.name };
	return bot ? { botId: bot.id, name: bot.name } : null;
}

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
		return { file: row.file, creator: authorOf(row.creator, row.memberCreator) };
	});

const requireWrittenFile = (fileId: string, projectId: string, lock = false) =>
	writtenFileWhere(fileId, eq(file.projectId, projectId), { lock }).pipe(
		Effect.filterOrFail(
			(found) => found !== undefined,
			() => new ResourceHidden({ resource: "file" }),
		),
	);

/** Written files with their creator, for a scope to narrow. */
const writtenFilesWithCreator = (db: Executor) =>
	db
		.select({
			file,
			creator: { id: bot.id, name: bot.name },
			memberCreator: { id: member.id, name: member.name },
		})
		.from(file)
		.leftJoin(bot, eq(bot.id, file.createdByBotId))
		.leftJoin(member, eq(member.id, file.createdByMemberId));

const listedWrittenFilesWhere = (scope: SQL) =>
	Effect.map(
		query((db) => writtenFilesWithCreator(db).where(scope).orderBy(desc(file.updatedAt))),
		(rows) =>
			rows.map((row) => toListedWrittenFile(row.file, authorOf(row.creator, row.memberCreator))),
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

/** Versions with their author, for a condition to narrow. */
const versionsWithAuthor = (db: Executor) =>
	db
		.select({
			version: fileVersion,
			author: { id: bot.id, name: bot.name },
			memberAuthor: { id: member.id, name: member.name },
		})
		.from(fileVersion)
		.leftJoin(bot, eq(bot.id, fileVersion.authorBotId))
		.leftJoin(member, eq(member.id, fileVersion.authorMemberId));

const versionsOf = (fileId: string) =>
	Effect.map(
		query((db) =>
			versionsWithAuthor(db)
				.where(eq(fileVersion.fileId, fileId))
				.orderBy(desc(fileVersion.number)),
		),
		(rows) =>
			rows.map((row) => toListedFileVersion(row.version, authorOf(row.author, row.memberAuthor))),
	);

/** The largest number `file_version.number`, a PostgreSQL `integer`, can hold. */
const LARGEST_VERSION_NUMBER = 2 ** 31 - 1;

/** Version `number` of the file, or `undefined` when it has none, as for a number no version could have. */
const versionRow = (fileId: string, number: number) =>
	!Number.isInteger(number) || number < 1 || number > LARGEST_VERSION_NUMBER
		? Effect.succeed(undefined)
		: versionRowIn(fileId, number);

const versionRowIn = (fileId: string, number: number) =>
	Effect.map(
		query((db) =>
			versionsWithAuthor(db)
				.where(and(eq(fileVersion.fileId, fileId), eq(fileVersion.number, number)))
				.limit(1),
		),
		([row]) => row && { ...row.version, author: authorOf(row.author, row.memberAuthor) },
	);

/** The file as of version `number`, or `undefined` when it has no such version. */
const atVersionIn = (blobs: BlobStore.Interface) => (found: FoundFile, number: number) =>
	Effect.gen(function* () {
		const version = yield* versionRow(found.file.id, number);
		if (!version) return undefined;
		const content = yield* versionContent(blobs, found.file.id, version.id);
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
	author: { botId: string } | { memberId: string },
) =>
	Effect.andThen(
		query((db) =>
			db.insert(fileVersion).values({
				id: versionId,
				fileId,
				number,
				contentType,
				size,
				...("botId" in author
					? { authorBotId: author.botId }
					: { authorMemberId: author.memberId }),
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
