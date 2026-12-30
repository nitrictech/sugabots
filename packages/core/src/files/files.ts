export * as Files from "./files.ts";

import {
	type FileAuthor,
	type FileWriteOutcome,
	importKind,
	isEditedLive,
	type ListedFile,
	type ListedFileVersion,
	type ListedWrittenFile,
	type LiveFileKind,
	MAX_FILE_CONTENT_CHARACTERS,
	MAX_FILE_TITLE_CHARACTERS,
	type OpenedFile,
	UNTITLED_FILE_NAMES,
	type WrittenFile,
	type WrittenFileKind,
	type WrittenFilePart,
} from "@sugabots/contracts";
import { deckFromHtml, htmlOfDeck, readDeckHtml } from "@sugabots/contracts/deck-html";
import type { ChatFileNotFound } from "@sugabots/contracts/errors/chat-reads";
import { type FileTooLarge, MessageNotFinished } from "@sugabots/contracts/errors/chats";
import {
	DeckHtmlRefused,
	FileContentTooLarge,
	FileEditTextUnmatched,
	type FileImageNotOfType,
	type FileImagesFull,
	FileKindFixed,
	FileStale,
	InvalidFileWrite,
	type LiveDocumentUnreadable,
	PageImagesRefused,
	ReviewedFileChanged,
	type SuggestionBlocked,
} from "@sugabots/contracts/errors/files";
import {
	ActionForbidden,
	ApprovalRefused,
	type BotCannotReach,
	ResourceHidden,
} from "@sugabots/contracts/errors/proofs";
import {
	fileNameFromHeading,
	liveDocumentFromText,
	readLiveDocumentText,
} from "@sugabots/contracts/live-document-text";
import type { InputOf, OutputOf } from "@sugabots/contracts/operations";
import { DECK_STYLES } from "@sugabots/contracts/operations/files";
import { and, desc, eq, inArray, notExists, or, type SQL } from "drizzle-orm";
import { Context, Effect, Layer, Stream } from "effect";
import { BlobStore } from "../blob-store/blob-store.ts";
import { BlobDeletions } from "../blob-store/deletions.ts";
import {
	commitWrittenFile,
	executionFence,
	type FenceRefusal,
	recordTurnSources,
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
	chatFile,
	type FileRow,
	type FileVersionRow,
	file,
	fileEditRequest,
	fileVersion,
	message,
	placedChat,
	turn,
	user,
} from "../database/schema.ts";
import { Ids, isUuid } from "../ids/ids.ts";
import type { BotPrincipal } from "../principal.ts";
import type { Approved } from "../proofs/approved.ts";
import type { CanChangeFile } from "../proofs/can-change-file.ts";
import { type CanDeleteFile, type CanEditFile, commitFileChange } from "../proofs/can-edit-file.ts";
import { type CanChangeChat, changesIn } from "../proofs/project-permissions.ts";
import type { ReachesChat } from "../proofs/reaches-chat.ts";
import type { ReachesFile } from "../proofs/reaches-file.ts";
import type { ReachesProject } from "../proofs/reaches-project.ts";
import type { SignedInUser } from "../proofs/signed-in-user.ts";
import { reachChanged } from "../streams/reach-changes.ts";
import { processLayer, Tier } from "../tiers.ts";
import { ChatFileStore } from "./chat-file-store.ts";
import { copyImages, FileImages } from "./images.ts";
import {
	addsMalformedSlideImage,
	readHtml,
	slideImageReplacementParts,
} from "./live-documents/html-reader.ts";
import { LiveDocuments } from "./live-documents/live-documents.ts";
import { contentRevision, versionContent, versionKey } from "./versions.ts";

/**
 * Project files outlive their chats. The first version of an upload keeps
 * its original bytes. Importing adds the first editable version.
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
		member: SignedInUser<P>,
		source: Omit<InputOf<"files.create">, "projectId">,
	) => Effect.Effect<{ fileId: string }, ActionForbidden | ResourceHidden>;
	readonly original: <P, F>(
		reach: ReachesFile<P, F>,
	) => Effect.Effect<OutputOf<"files.original">, ResourceHidden>;
	readonly importUpload: <P, F>(
		edit: CanEditFile<P, F>,
		content: string,
	) => Effect.Effect<
		void,
		| ActionForbidden
		| BotCannotReach
		| ResourceHidden
		| FileStale
		| MessageNotFinished
		| FileContentTooLarge
		| DeckHtmlRefused
	>;
	readonly rename: <P, F>(
		edit: CanEditFile<P, F>,
		title: string,
	) => Effect.Effect<void, ResourceHidden | ActionForbidden | BotCannotReach>;
	/**
	 * All files saved in this project, newest change first.
	 */
	readonly listInProject: <P, J>(reach: ReachesProject<P, J>) => Effect.Effect<ListedFile[]>;
	/** The file `reach` is about, at its current version. */
	readonly get: <P, F>(reach: ReachesFile<P, F>) => Effect.Effect<OpenedFile, ResourceHidden>;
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
	) => Effect.Effect<OpenedFile, ResourceHidden>;
	/** Deletes the file and all its versions. Stored content is removed after commit. */
	readonly remove: <P, F>(
		deletion: CanDeleteFile<P, F>,
	) => Effect.Effect<void, ResourceHidden | ActionForbidden | BotCannotReach>;
	readonly listWritten: <P, C, X>(
		reach: ReachesChat<P, C>,
		approved: Approved<P, X, [C], "files.listWritten">,
	) => Effect.Effect<ListedWrittenFile[]>;
	/** The written file at its current version, or as its live document holds it when it has one. */
	readonly readWritten: <P, F, X>(
		reach: ReachesFile<P, F>,
		approved: Approved<P, X, [F], "files.readWritten">,
	) => Effect.Effect<WrittenFile & { revision: string }, ResourceHidden | LiveDocumentUnreadable>;
	/**
	 * Stores what the member reviewed of the file as the content of a new one,
	 * which `recordCopy` makes. Content never recorded is deleted later.
	 */
	readonly prepareCopy: <P, F>(
		reach: ReachesFile<P, F>,
		reviewed: { title: string; revision: string },
	) => Effect.Effect<PreparedCopy, ResourceHidden | LiveDocumentUnreadable | ReviewedFileChanged>;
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
		| FileEditTextUnmatched
		| ChatFileNotFound
		| FileTooLarge
		| FileImageNotOfType
		| FileImagesFull
		| PageImagesRefused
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

	/** The file `reach` is about, in the project it was found in. */
	const fileIn = <P, F>(reach: ReachesFile<P, F>) =>
		requireFile(reach.file.value, reach.project.id);

	const readVersion = <P, F>(reach: ReachesFile<P, F>, number?: number) =>
		Effect.gen(function* () {
			const found = yield* fileIn(reach);
			const version = yield* versionRow(found.file.id, number ?? found.file.currentVersion);
			if (!version) return yield* new ResourceHidden({ resource: "file" });
			const shownVersion = toListedFileVersion(version, version.author);
			if (shownVersion.original)
				return {
					...listedFields(found.file, found.creator),
					kind: "upload" as const,
					original: shownVersion.original,
					shownVersion,
				};
			const shown = yield* atVersion(found, version);
			const viewer = reach.principal.value;
			if (
				shown.chatId !== null ||
				viewer._tag !== "UserSession" ||
				!isEditedLive(shown) ||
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
							eq(message.authorMemberId, viewer.userId),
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
		Effect.gen(function* () {
			const writer = yield* fileWriter(approved);
			// Even a rejected edit can reveal the current version or how many times text matched.
			if (approved.directAccess)
				yield* recordTurnSources(writer.principal, {
					projects: [canChange.reach.project.id],
					access: approved.directAccess,
				});
			const replay = yield* replayFileWrite(writer);
			if (replay) return replay;
			const id = canChange.reach.file.value;
			const versionId = yield* ids.next;
			const key = versionKey(id, versionId);
			const staged = yield* BlobDeletions.stage(key);
			const write = Effect.fnUntraced(function* (store: StoreContent) {
				const found = yield* requireFile(id, canChange.reach.project.id, true);
				const row = found.file;
				if (row.kind === "upload") return yield* new ResourceHidden({ resource: "file" });
				const kind = row.kind;
				const wrongKind = change.wrongKind?.(row.kind);
				if (wrongKind) return yield* Effect.fail(wrongKind);
				const number = yield* nextVersion(found, change.baseVersion);
				const prepare = (
					text: string,
				): Effect.Effect<LiveDocuments.PreparedRewrite<E>, E | FileStale> =>
					change.baseRevision !== undefined && contentRevision(text) !== change.baseRevision
						? Effect.fail(new FileStale({ currentVersion: row.currentVersion }))
						: change.prepare(kind, text);
				const renaming = change.title !== undefined && change.title !== row.title;
				let text: string;
				let pictureNote: string | undefined;
				let keepVersionImages: Effect.Effect<void, E> = Effect.void;
				const liveKind = isEditedLive(row) ? row.kind : undefined;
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
					const version = yield* versionRow(row.id, change.baseVersion);
					if (!version) return yield* new ResourceHidden({ resource: "file" });
					const current = yield* atVersion(found, version);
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
				const contentType = CONTENT_TYPES[row.kind];
				const { size } = yield* store(contentType, text);
				const titleFollowsContent = row.titleFollowsContent && !renaming;
				const title =
					titleFollowsContent && liveKind
						? fileNameFromHeading(liveDocumentFromText(liveKind, text, readHtml))
						: (change.title ?? row.title);
				// A private automation can update a page it didn't create. Keep the preview warning
				// even after the run is gone or a later edit comes from a direct chat.
				const outsideRun =
					row.outsideRun ??
					(writer.principal.bounds.kind === "privateRun"
						? yield* outsideRunIn(writer.principal.chat)
						: null);
				yield* query((db) =>
					db
						.update(file)
						.set({ title, titleFollowsContent, currentVersion: number, outsideRun })
						.where(eq(file.id, id)),
				);
				if (liveKind && title !== row.title) yield* live.notifyNameChanged(id, title);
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
					...(pictureNote ? { note: pictureNote } : {}),
				};
			});
			return yield* storeAndRecord(blobs, key, (store) =>
				commitWrittenFile(fileWriteFence(writer), writer.toolCallId, write(store)),
			);
		});

	const readCurrent = <P, F>(reach: ReachesFile<P, F>) =>
		Effect.gen(function* () {
			const found = yield* fileIn(reach);
			const version = yield* versionRow(found.file.id, found.file.currentVersion);
			if (!version || found.file.kind === "upload")
				return yield* new ResourceHidden({ resource: "file" });
			const liveText = isEditedLive(found.file) ? yield* live.textForBots(reach) : undefined;
			const content = liveText ?? (yield* versionContent(blobs, found.file.id, version.id));
			return {
				...toWrittenFile(found, found.file.kind, version, version.author, content),
				revision: contentRevision(content),
			};
		});

	return Service.of({
		createInProject: (reach, member, { kind, uploadId, title }) =>
			operation(
				"createInProject",
				Effect.gen(function* () {
					if (!changesIn(reach.as, reach.facts))
						return yield* new ActionForbidden({ proof: "CanEditFile" });
					if (uploadId)
						return yield* saveUpload(uploadId, reach.project.value, member.userId, kind, title);
					if (kind === "upload") return yield* new ResourceHidden({ resource: "file" });
					const content = kind === "slides" ? htmlOfDeck(deckFromHtml("", readHtml)) : "# ";
					const result = yield* createWrittenFile(
						blobs,
						ids,
						{
							projectId: reach.project.value,
							memberId: member.userId,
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
		original: (reach) =>
			operation(
				"original",
				Effect.gen(function* () {
					const found = yield* fileIn(reach);
					const version = yield* versionRow(found.file.id, 1);
					if (!version?.originalKey || !version.originalName)
						return yield* new ResourceHidden({ resource: "file" });
					const original = yield* blobs.get(version.originalKey).pipe(
						Effect.catchTag("BlobNotFound", () => Effect.succeed(undefined)),
						Effect.orDie,
					);
					if (!original) return yield* new ResourceHidden({ resource: "file" });
					return {
						name: version.originalName,
						contentType: version.contentType,
						stream: original.stream,
					};
				}),
			),
		importUpload: (edit, content) =>
			operation(
				"importUpload",
				Effect.gen(function* () {
					const { reach } = edit;
					const fileId = reach.file.value;
					const viewer = reach.principal.value;
					const originalName = (yield* versionRow(fileId, 1))?.originalName;
					const kind = originalName && importKind(originalName);
					if (!kind || viewer._tag !== "UserSession")
						return yield* new ResourceHidden({ resource: "file" });
					const text = yield* versionTextOf(kind, content);
					yield* withContent(blobs, ids, fileId, kind, text, (stored) =>
						commitFileChange(
							edit,
							recordImport(fileId, reach.project.id, viewer.userId, kind, originalName, stored),
						),
					);
				}),
			),
		rename: (edit, title) =>
			operation(
				"rename",
				commitFileChange(
					edit,
					Effect.gen(function* () {
						const { reach } = edit;
						const { file: current } = yield* requireFile(reach.file.value, reach.project.id, true);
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
		listInProject: (reach) => operation("listInProject", listedFilesIn(reach.project.value)),

		get: (reach) => operation("get", readVersion(reach)),

		summary: (reach) =>
			operation(
				"summary",
				Effect.flatMap(fileIn(reach), ({ file, creator }) =>
					file.kind === "upload"
						? Effect.fail(new ResourceHidden({ resource: "file" }))
						: Effect.succeed({ ...listedFields(file, creator), kind: file.kind }),
				),
			),

		versions: (reach) =>
			operation(
				"versions",
				Effect.flatMap(fileIn(reach), (found) => versionsOf(found.file.id)),
			),

		getVersion: (reach, version) => operation("getVersion", readVersion(reach, version)),

		remove: (deletion) =>
			operation(
				"remove",
				commitFileChange(
					deletion,
					Effect.gen(function* () {
						const { reach } = deletion;
						const [removed] = yield* query((db) =>
							db
								.delete(file)
								.where(and(eq(file.id, reach.file.value), eq(file.projectId, reach.project.id)))
								.returning({ id: file.id }),
						);
						if (!removed) return yield* new ResourceHidden({ resource: "file" });
						yield* outbox.publish([
							reachChanged(reach.workspace, { kind: "workspace", filesOnly: true }),
						]);
					}),
				),
			),

		listWritten: (reach, _approved) =>
			operation(
				"listWritten",
				Effect.map(listedFilesIn(reach.project.id), (rows) =>
					rows.filter((row) => row.kind !== "upload"),
				),
			),

		readWritten: (reach, _approved) => operation("readWritten", readCurrent(reach)),

		prepareCopy: (reach, reviewed) =>
			operation(
				"prepareCopy",
				Effect.gen(function* () {
					const { id, kind, title, content, revision, outsideRun } = yield* readCurrent(reach);
					if (title !== reviewed.title || revision !== reviewed.revision)
						return yield* new ReviewedFileChanged();
					const fileId = yield* ids.next;
					const versionId = yield* ids.next;
					const contentType = CONTENT_TYPES[kind];
					// The whole folder, so its images are deleted with its text.
					const staged = yield* BlobDeletions.stage(BlobStore.key("files", fileId));
					const text = yield* copyImages(blobs, content, id, fileId);
					const { size } = yield* blobs
						.put(versionKey(fileId, versionId), {
							stream: Stream.succeed(new TextEncoder().encode(text)),
							contentType,
						})
						.pipe(Effect.orDie);
					return {
						part: { type: "written_file" as const, fileId, kind, title, version: 1 },
						outsideRun,
						stored: { versionId, contentType, size, staged },
					};
				}),
			),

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

export interface PreparedCopy {
	/** The copy as the message sharing it shows it. */
	readonly part: WrittenFilePart;
	readonly outsideRun: WrittenFile["outsideRun"];
	readonly stored: StoredContent;
}

/** Makes `copy` a file of the project's by the member, in the caller's transaction. */
export const recordCopy = (
	{ part, outsideRun, stored }: PreparedCopy,
	by: { projectId: string; memberId: string },
) =>
	Effect.andThen(
		query((db) =>
			db.insert(file).values({
				id: part.fileId,
				projectId: by.projectId,
				createdByMemberId: by.memberId,
				kind: part.kind,
				title: part.title,
				currentVersion: part.version,
				outsideRun,
			}),
		),
		insertVersion(part.fileId, part.version, stored, by),
	);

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
	write: Effect.Effect<FileWriteOutcome, E, Database | Transaction>,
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
						kind: input.kind,
						title: row.title,
						version: row.currentVersion,
					};
				}),
			),
		);
	});

/** withContent stages a unique blob and removes it if no version committed with it. */
const withContent = <A, E, R>(
	blobs: BlobStore.Interface,
	ids: Ids.Interface,
	fileId: string,
	kind: WrittenFileKind,
	content: VersionText,
	record: (stored: StoredContent) => Effect.Effect<{ receipt: A; usedContent: boolean }, E, R>,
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
 * deck empty or lose some of it.
 */
function versionTextOf(
	kind: WrittenFileKind,
	content: string,
	previous?: string,
): Effect.Effect<VersionText, DeckHtmlRefused> {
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
const SUGGESTED_NOTES: Record<LiveFileKind, string> = {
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
const UNCHANGED_NOTES: Record<LiveFileKind, string> = {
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
		const embedsPicture =
			typeof newText !== "string" && newText.some((part) => typeof part !== "string");
		if (kind === "html" && embedsPicture) return yield* new PageImagesRefused();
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
		if (placements.length && kind !== "html") {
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

/** The outside event that started the run writing the file, if any. */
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

/** The file `fileId`, where `scope` holds of it. */
const fileWhere = (fileId: string, scope: SQL | undefined, options: { lock?: boolean } = {}) =>
	Effect.gen(function* () {
		if (!isUuid(fileId)) return undefined;
		const [row] = yield* query((db) => {
			const select = db
				.select(fileWithCreator)
				.from(file)
				.leftJoin(bot, eq(bot.id, file.createdByBotId))
				.leftJoin(user, eq(user.id, file.createdByMemberId))
				.where(and(eq(file.id, fileId), scope))
				.limit(1);
			return options.lock ? select.for("update", { of: file }) : select;
		});
		if (!row) return undefined;
		return { file: row.file, creator: authorOf(row.creator, row.memberCreator) };
	});

const requireFile = (fileId: string, projectId: string, lock = false) =>
	fileWhere(fileId, eq(file.projectId, projectId), { lock }).pipe(
		Effect.filterOrFail(
			(found) => found !== undefined,
			() => new ResourceHidden({ resource: "file" }),
		),
	);

const fileWithCreator = {
	file,
	creator: { id: bot.id, name: bot.name },
	memberCreator: { id: user.id, name: user.name },
};

const listedFilesIn = (projectId: string) =>
	Effect.map(
		query((db) =>
			db
				.select({ ...fileWithCreator, version: fileVersion })
				.from(file)
				.leftJoin(bot, eq(bot.id, file.createdByBotId))
				.leftJoin(user, eq(user.id, file.createdByMemberId))
				.leftJoin(
					fileVersion,
					and(eq(fileVersion.fileId, file.id), eq(fileVersion.number, 1), eq(file.kind, "upload")),
				)
				.where(eq(file.projectId, projectId))
				.orderBy(desc(file.updatedAt)),
		),
		(rows) =>
			rows.map(({ file, creator, memberCreator, version }): ListedFile => {
				const fields = listedFields(file, authorOf(creator, memberCreator));
				if (file.kind !== "upload") return { ...fields, kind: file.kind };
				const original = version && originalOf(version);
				if (!original) throw new Error("An upload requires an original version");
				return { ...fields, kind: file.kind, original };
			}),
	);

/** Versions with their author, for a condition to narrow. */
const versionsWithAuthor = (db: Executor) =>
	db
		.select({
			version: fileVersion,
			author: { id: bot.id, name: bot.name },
			memberAuthor: { id: user.id, name: user.name },
		})
		.from(fileVersion)
		.leftJoin(bot, eq(bot.id, fileVersion.authorBotId))
		.leftJoin(user, eq(user.id, fileVersion.authorMemberId));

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

const versionRow = (fileId: string, number: number) =>
	Effect.map(
		query((db) =>
			versionsWithAuthor(db)
				.where(and(eq(fileVersion.fileId, fileId), eq(fileVersion.number, number)))
				.limit(1),
		),
		([row]) => row && { ...row.version, author: authorOf(row.author, row.memberAuthor) },
	);

const atVersionIn =
	(blobs: BlobStore.Interface) =>
	(found: FoundFile, version: FileVersionRow & { author: FileAuthor }) =>
		Effect.gen(function* () {
			if (found.file.kind === "upload" || version.originalKey)
				return yield* new ResourceHidden({ resource: "file" });
			const content = yield* versionContent(blobs, found.file.id, version.id);
			return toWrittenFile(found, found.file.kind, version, version.author, content);
		});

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

const listedFields = (row: FileRow, creator: FileAuthor) => ({
	id: row.id,
	chatId: row.createdInChatId,
	title: row.title,
	version: row.currentVersion,
	createdBy: creator,
	createdAt: row.createdAt.toISOString(),
	updatedAt: row.updatedAt.toISOString(),
});

const originalOf = (row: FileVersionRow) =>
	row.originalName === null
		? undefined
		: { name: row.originalName, contentType: row.contentType, size: row.size };

const toListedFileVersion = (row: FileVersionRow, author: FileAuthor): ListedFileVersion => {
	const original = originalOf(row);
	return {
		number: row.number,
		...(original && { original }),
		author,
		createdAt: row.createdAt.toISOString(),
	};
};

const toWrittenFile = (
	found: FoundFile,
	kind: WrittenFileKind,
	version: FileVersionRow,
	author: FileAuthor,
	content: string,
): WrittenFile => ({
	...listedFields(found.file, found.creator),
	kind,
	...(found.file.outsideRun && { outsideRun: found.file.outsideRun }),
	content,
	shownVersion: toListedFileVersion(version, author),
});

function importedTitle(name: string) {
	return (
		name
			.replace(/\.[^.]+$/, "")
			.trim()
			.slice(0, MAX_FILE_TITLE_CHARACTERS)
			.trimEnd() || name
	);
}

/** Only the uploader can consume a private draft, in its own project and once. */
const saveUpload = (
	id: string,
	projectId: string,
	memberId: string,
	kind: LiveFileKind | "upload",
	title?: string,
) =>
	transaction(
		Effect.gen(function* () {
			const [upload] = yield* query((db) =>
				db
					.select()
					.from(chatFile)
					.where(and(eq(chatFile.id, id), ChatFileStore.unsentProjectUpload(projectId, memberId)))
					.for("update"),
			);
			if (!upload || (kind !== "upload" && importKind(upload.name) !== kind))
				return yield* new ResourceHidden({ resource: "file" });
			const fileId = upload.id;
			yield* query((db) =>
				db.insert(file).values({
					id: fileId,
					projectId,
					kind: "upload",
					title: title ?? upload.name,
					currentVersion: 1,
					createdByMemberId: memberId,
				}),
			);
			yield* query((db) =>
				db.insert(fileVersion).values({
					fileId,
					number: 1,
					originalKey: ChatFileStore.uploadKey(fileId),
					originalName: upload.name,
					size: upload.size,
					contentType: upload.contentType,
					authorMemberId: memberId,
				}),
			);
			yield* query((db) => db.delete(chatFile).where(eq(chatFile.id, fileId)));
			return { fileId };
		}),
	);

/** A bot's reply can still be withdrawn on retry or loss of access. */
const pendingReply = (db: Executor, fileId: string) =>
	db
		.select({ id: chatFile.id })
		.from(chatFile)
		.innerJoin(message, eq(message.id, chatFile.messageId))
		.leftJoin(turn, eq(turn.id, message.turnId))
		.where(
			and(
				eq(chatFile.id, fileId),
				eq(chatFile.kind, "bot_attachment"),
				or(
					eq(message.status, "writing"),
					eq(turn.retrying, true),
					eq(turn.endRequested, "lost_reach"),
				),
			),
		);

const recordImport = (
	fileId: string,
	projectId: string,
	memberId: string,
	kind: LiveFileKind,
	originalName: string,
	stored: StoredContent,
) =>
	Effect.gen(function* () {
		const found = yield* requireFile(fileId, projectId, true);
		const number = yield* nextVersion(found, 1);
		const title =
			found.file.title === originalName ? importedTitle(originalName) : found.file.title;
		const [saved] = yield* query((db) =>
			db
				.update(file)
				.set({ kind, currentVersion: number, title })
				.where(
					and(eq(file.id, fileId), eq(file.kind, "upload"), notExists(pendingReply(db, fileId))),
				)
				.returning({ id: file.id }),
		);
		if (!saved) return yield* new MessageNotFinished();
		yield* insertVersion(fileId, number, stored, { memberId });
		return { receipt: undefined, usedContent: true };
	});
