export * as Files from "./files.ts";

import {
	type FileAuthor,
	type FileWriteOutcome,
	isEditedLive,
	type ListedFile,
	type ListedFileVersion,
	type ListedMessageFile,
	type ListedWrittenFile,
	type LiveFileKind,
	MAX_FILE_CONTENT_CHARACTERS,
	MAX_FILE_IMAGES_BYTES,
	UNTITLED_FILE_NAMES,
	type WrittenFile,
	type WrittenFileKind,
} from "@sugabots/contracts";
import { deckFromHtml, htmlOfDeck, readDeckHtml } from "@sugabots/contracts/deck-html";
import type { ChatFileNotFound } from "@sugabots/contracts/errors/chat-reads";
import type { FileTooLarge } from "@sugabots/contracts/errors/chats";
import {
	DeckHtmlRefused,
	FileContentTooLarge,
	FileEditTextUnmatched,
	type FileImageNotOfType,
	FileImagesFull,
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
import { fileImageAddress } from "@sugabots/contracts/http";
import { fileNameFromHeading, liveDocumentFromText } from "@sugabots/contracts/live-document-text";
import type { InputOf } from "@sugabots/contracts/operations";
import { DECK_STYLES } from "@sugabots/contracts/operations/files";
import { and, desc, eq, inArray, isNotNull, or, type SQL, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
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
import { EventOutbox } from "../database/events/outbox.ts";
import {
	automationRun,
	type BotRow,
	bot,
	type FileRow,
	type FileVersionRow,
	file,
	fileEditRequest,
	fileVersion,
	member,
	message,
	placedChat,
	projectChat,
	WRITTEN_FILE_KINDS,
} from "../database/schema.ts";
import { Ids, isUuid } from "../ids/ids.ts";
import type { BotPrincipal } from "../principal.ts";
import type { Approved } from "../proofs/approved.ts";
import type { CanChangeFile } from "../proofs/can-change-file.ts";
import type { CanManageChats } from "../proofs/chat-permissions.ts";
import type { IsMember } from "../proofs/is-member.ts";
import { type CanChangeChat, changesIn } from "../proofs/project-permissions.ts";
import type { ReachesChat } from "../proofs/reaches-chat.ts";
import type { ReachesFile } from "../proofs/reaches-file.ts";
import type { ReachesPage } from "../proofs/reaches-page.ts";
import type { ReachesProject } from "../proofs/reaches-project.ts";
import { reachNarrowed } from "../streams/reach-changes.ts";
import { processLayer, Tier } from "../tiers.ts";
import { FileImages } from "./images.ts";
import {
	addsMalformedSlideImage,
	readHtml,
	slideImageReplacementParts,
} from "./live-documents/html-reader.ts";
import { LiveDocuments } from "./live-documents/live-documents.ts";
import { contentRevision, versionContent, versionKey } from "./versions.ts";

/**
 * Reading files, for operations that have proved their principal reaches
 * them. A file is reached through the chat it was uploaded or made in: a
 * project's by the members in the project, a bot's by whoever reaches the
 * bot. One made in an automation's run belongs to the automation's feed,
 * which lists the run. Only a file a bot wrote is read here, with its
 * versions; a file on a message is read through its chat (see
 * `chats/chats/chat-files.ts`). Deleting a written file takes managing the
 * chats of its project.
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
		kind: LiveFileKind,
	) => Effect.Effect<{ fileId: string }, ActionForbidden>;
	/**
	 * The files uploaded or made in the chats of the project `reach` is
	 * about, and what was opened from them, newest change first.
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
		| FileKindFixed
		| FileContentTooLarge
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

	/** The written file `reach` is about, in the chat it was found in; hidden when it isn't one a bot wrote. */
	const writtenFileIn = <P, F>(reach: ReachesFile<P, F>) =>
		requireWrittenFile(reach.file.value, reach.chat);

	const readVersion = <P, F>(reach: ReachesFile<P, F>, number?: number) =>
		Effect.gen(function* () {
			const found = yield* writtenFileIn(reach);
			const shown = yield* shownOrHidden(atVersion(found, number ?? found.file.currentVersion));
			const viewer = reach.principal.value;
			if (
				reach.chat !== null ||
				viewer._tag !== "MemberSession" ||
				!isEditedLive(shown) ||
				shown.shownVersion.number !== shown.version
			)
				return shown;
			const [last] = yield* query((db) =>
				db
					.select({ lastEditChatId: projectChat.chatId })
					.from(fileEditRequest)
					.innerJoin(message, eq(message.id, fileEditRequest.messageId))
					.innerJoin(projectChat, eq(projectChat.chatId, message.chatId))
					.where(
						and(
							eq(fileEditRequest.fileId, shown.id),
							eq(message.authorMemberId, viewer.member),
							eq(projectChat.projectId, reach.project.id),
						),
					)
					.orderBy(desc(message.createdAt), desc(message.id))
					.limit(1),
			);
			return { ...shown, ...last };
		});

	const changeFile = <P, F, X, Refusal, PreparationError>(
		canChange: CanChangeFile<P, F>,
		approved: Approved<P, X, [F], "files.write" | "files.edit">,
		change: LiveChange<Refusal, PreparationError>,
	) =>
		Effect.gen(function* () {
			const writer = yield* fileWriter(approved);
			const replay = yield* replayFileWrite(writer);
			if (replay) return replay;
			const id = canChange.reach.file.value;
			const versionId = yield* ids.next;
			const key = versionKey(id, versionId);
			const staged = yield* BlobDeletions.stage(key);
			const write = Effect.gen(function* () {
				const found = yield* requireWrittenFile(id, canChange.reach.chat, true);
				const row = found.file;
				const wrongKind = change.wrongKind?.(row.kind);
				if (wrongKind) return yield* Effect.fail(wrongKind);
				const number = yield* nextVersion(found, change.baseVersion);
				const prepare = (text: string) => change.prepare(row.kind, text);
				const renaming = change.title !== undefined && change.title !== row.name;
				let text: string;
				let keepVersionImages: Effect.Effect<void, PreparationError> = Effect.void;
				const liveKind = isEditedLive(row) ? row.kind : undefined;
				const rewritten = liveKind
					? yield* live.rewrite(canChange, approved, prepare, renaming)
					: undefined;
				if (rewritten && liveKind) {
					if (rewritten.outcome === "suggested") {
						return { status: "suggested" as const, note: SUGGESTED_NOTES[liveKind] };
					}
					if (rewritten.outcome === "unchanged" && !renaming) {
						const refusal = change.refusedUnchanged?.(rewritten.text);
						if (refusal !== undefined) return yield* Effect.fail(refusal);
						return { status: "unchanged" as const, note: UNCHANGED_NOTES[liveKind] };
					}
					text = rewritten.text;
				} else {
					const current = yield* shownOrHidden(atVersion(found, change.baseVersion));
					if (
						change.baseRevision !== undefined &&
						contentRevision(current.content) !== change.baseRevision
					)
						return yield* new FileStale({ currentVersion: row.currentVersion });
					const { content: changed, keepImages } = yield* prepare(current.content);
					if (changed === undefined) {
						const refusal = change.refusedUnchanged?.(current.content);
						if (refusal !== undefined) return yield* Effect.fail(refusal);
						return yield* Effect.die(new Error("An unmatched edit needs a refusal"));
					}
					text = yield* versionTextOf(row.kind, changed, current.content);
					if (row.kind === "slides" && !renaming && current.content === text)
						return { status: "unchanged" as const, note: UNCHANGED_NOTES.slides };
					keepVersionImages = keepImages;
				}
				if (text.length > MAX_FILE_CONTENT_CHARACTERS)
					return yield* new FileContentTooLarge({ maxCharacters: MAX_FILE_CONTENT_CHARACTERS });
				yield* keepVersionImages;
				const contentType = CONTENT_TYPES[row.kind];
				const { size } = yield* blobs
					.put(key, { stream: Stream.succeed(new TextEncoder().encode(text)), contentType })
					.pipe(Effect.orDie);
				const nameFromHeading = row.nameFromHeading && !renaming;
				const title =
					nameFromHeading && liveKind
						? fileNameFromHeading(liveDocumentFromText(liveKind, text, readHtml))
						: (change.title ?? row.name);
				yield* query((db) =>
					db
						.update(file)
						.set({ name: title, nameFromHeading, currentVersion: number })
						.where(eq(file.id, id)),
				);
				if (liveKind && title !== row.name) yield* live.notifyNameChanged(id, title);
				yield* insertVersion(
					row,
					number,
					{ versionId, contentType, size, staged },
					{ botId: writer.principal.bot },
				);
				return { status: "written" as const, fileId: id, kind: row.kind, title, version: number };
			});
			const { receipt } = yield* commitWrittenFile(
				fileWriteFence(writer),
				writer.toolCallId,
				write,
			).pipe(Effect.onError(() => blobs.delete(key).pipe(Effect.ignore)));
			return receipt;
		});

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
		listInProject: (reach) =>
			operation(
				"listInProject",
				listedWhere(
					or(
						eq(file.projectId, reach.project.value),
						eq(listingChat.projectId, reach.project.value),
					),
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
					const found = yield* requireWrittenFile(reach.file.value, reach.chat);
					const shown = yield* shownOrHidden(atVersion(found, reach.version));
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
			operation(
				"listWritten",
				listedWrittenFilesWhere(
					or(eq(file.projectId, reach.project.id), eq(listingChat.projectId, reach.project.id)),
				),
			),

		readWritten: (reach, _approved) =>
			operation(
				"readWritten",
				Effect.gen(function* () {
					const found = yield* writtenFileIn(reach);
					const version = yield* versionRow(found.file.id, found.file.currentVersion);
					if (!version) return yield* new ResourceHidden({ resource: "file" });
					const liveText = isEditedLive(found.file) ? yield* live.textForBots(reach) : undefined;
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
						{ botId: writer.principal.bot, chatId },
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
						prepare: () => Effect.succeed({ content: input.content, keepImages: Effect.void }),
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
					prepare: (kind, text) => prepareEditText(images, canChange, kind, approved.input, text),
					refusedUnchanged: (text) => {
						const matches = occurrences(text, approved.input.oldText);
						return matches === 1 ? undefined : new FileEditTextUnmatched({ matches });
					},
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

/** seedWrittenFile creates a file for a scripted showcase or test fixture. */
export const seedWrittenFile = (by: { botId: string; chatId: string }, input: NewWrittenFile) =>
	Effect.gen(function* () {
		const written = yield* createWrittenFile(
			yield* BlobStore.Service,
			yield* Ids.Service,
			by,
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
	by: { botId: string; chatId: string } | { memberId: string; projectId: string },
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
					const row = yield* query((db) =>
						db
							.insert(file)
							.values({
								id: fileId,
								...("chatId" in by
									? { chatId: by.chatId, createdByBotId: by.botId }
									: {
											projectId: by.projectId,
											createdByMemberId: by.memberId,
											nameFromHeading: true,
										}),
								kind: input.kind,
								name: input.title,
								currentVersion: 1,
							})
							.returning(),
					).pipe(Effect.flatMap(writtenRow("file")));
					const written = asWritten(row);
					yield* insertVersion(written, 1, stored, by);
					return {
						status: "written" as const,
						fileId: written.id,
						kind: written.kind,
						title: written.name,
						version: written.currentVersion,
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

/** A `file` row of a written kind, with the columns that kind sets. */
type WrittenFileRow = FileRow & { kind: WrittenFileKind; name: string; currentVersion: number };

/** A bot's change to a live document, as its call asks for it. */
interface LiveChange<Refusal, PreparationError> {
	readonly wrongKind?: (kind: WrittenFileKind) => Refusal | undefined;
	readonly baseRevision?: string;
	/** The version the change is based on, which must still be the file's current one. */
	readonly baseVersion: number;
	readonly prepare: (
		kind: WrittenFileKind,
		text: string,
	) => Effect.Effect<LiveDocuments.PreparedRewrite<PreparationError>, PreparationError>;
	/**
	 * Why a change that left the document as it was, which now reads as
	 * `text`, couldn't be made as asked, if it couldn't.
	 */
	readonly refusedUnchanged?: (text: string) => Refusal | undefined;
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

/** Builds the replacement text before a rewrite. Only a change that will be published keeps its images. */
const prepareEditText = <P, F>(
	images: FileImages.Interface,
	canChange: CanChangeFile<P, F>,
	kind: WrittenFileKind,
	{ oldText, newText }: InputOf<"files.edit">,
	text: string,
) =>
	Effect.gen(function* () {
		const prepared = new Map<string, FileImages.PreparedImage>();
		const parts: string[] = [];
		let bytes = 0;
		if (occurrences(text, oldText) !== 1) return { content: undefined, keepImages: Effect.void };
		const start = text.indexOf(oldText);
		const prefix = text.slice(0, start);
		const suffix = text.slice(start + oldText.length);
		const replacementParts =
			typeof newText === "string" && kind === "slides"
				? slideImageReplacementParts(prefix + newText + suffix, start, start + newText.length)
				: [prefix, ...(typeof newText === "string" ? [newText] : newText), suffix];
		const placements = new Map<string, string>();
		if (!replacementParts) return yield* new DeckHtmlRefused({ reason: "imagePlacement" });
		for (const part of replacementParts) {
			if (typeof part === "string") {
				parts.push(part);
				continue;
			}
			let image = prepared.get(part.imageAttachment);
			if (!image) {
				image = yield* images.prepareAttachment(canChange, part.imageAttachment);
				prepared.set(part.imageAttachment, image);
				bytes += image.size;
				if (bytes > MAX_FILE_IMAGES_BYTES)
					return yield* new FileImagesFull({ maxSize: MAX_FILE_IMAGES_BYTES });
			}
			const address = fileImageAddress(image.ids);
			if (kind === "slides") {
				// A picture already on the slide can have the same address. Verify each insertion separately.
				const marker = `file-edit-image-${crypto.randomUUID()}`;
				placements.set(marker, address);
				parts.push(imageMarkup(kind, marker, part.alt));
			} else {
				parts.push(imageMarkup(kind, address, part.alt));
			}
		}
		let content = parts.join("");
		if (placements.size) {
			const reading = readDeckHtml(content, readHtml);
			const found = new Set<string>();
			if (reading.outcome === "deck")
				reading.deck.descendants((node) => {
					if (node.type.name === "image") found.add(node.attrs.src);
				});
			for (const [marker, address] of placements) {
				if (!found.has(marker)) return yield* new DeckHtmlRefused({ reason: "imagePlacement" });
				content = content.replace(marker, address);
			}
		}
		return {
			content,
			keepImages: Effect.forEach(prepared.values(), (image) => image.keep, { discard: true }),
		};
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

/** How many times `text` appears in `content`. */
const occurrences = (content: string, text: string) =>
	text === "" ? 0 : content.split(text).length - 1;

/** `row`, read from where only written files are, as one; the `file_source_valid` check keeps it so. */
function asWritten(row: FileRow): WrittenFileRow {
	if (!isWrittenKind(row.kind) || row.name === null || row.currentVersion === null) {
		throw new Error(`File ${row.id} is not a written file`);
	}
	return row as WrittenFileRow;
}

function isWrittenKind(kind: FileRow["kind"]): kind is WrittenFileKind {
	return (WRITTEN_FILE_KINDS as readonly string[]).includes(kind);
}

const isWritten = inArray(file.kind, [...WRITTEN_FILE_KINDS]);

interface FoundFile {
	file: WrittenFileRow;
	creator: FileAuthor;
	outsideRun?: WrittenFile["outsideRun"];
}

function authorOf(
	bot: Pick<BotRow, "id" | "name"> | null,
	member: { id: string; name: string } | null,
): FileAuthor {
	if (member) return { memberId: member.id, name: member.name };
	return bot ? { botId: bot.id, name: bot.name } : null;
}

/** The written file `fileId` where `scope` holds of it and the chat it was made in. */
const writtenFileWhere = (
	fileId: string,
	scope: SQL | undefined,
	options: { lock?: boolean } = {},
) =>
	Effect.gen(function* () {
		if (!isUuid(fileId)) return undefined;
		const [row] = yield* query((db) => {
			const select = writtenFilesWithCreator(db)
				.where(and(eq(file.id, fileId), isWritten, scope))
				.limit(1);
			return options.lock ? select.for("update", { of: file }) : select;
		});
		if (!row) return undefined;
		const outsideRun =
			row.triggerKind === "github" || row.triggerKind === "webhook" ? row.triggerKind : undefined;
		return {
			file: asWritten(row.file),
			creator: authorOf(row.creator, row.memberCreator),
			outsideRun,
		};
	});

const requireWrittenFile = (fileId: string, chatId: string | null, lock = false) =>
	writtenFileWhere(fileId, chatId === null ? isNotNull(file.projectId) : eq(file.chatId, chatId), {
		lock,
	}).pipe(
		Effect.filterOrFail(
			(found) => found !== undefined,
			() => new ResourceHidden({ resource: "file" }),
		),
	);

/** Files with the chat each was made in and the bot that made it, for a scope to narrow. */
const writtenFilesWithCreator = (db: Executor) =>
	db
		.select({
			file,
			creator: { id: bot.id, name: bot.name },
			memberCreator: { id: member.id, name: member.name },
			triggerKind: automationRun.triggerKind,
		})
		.from(file)
		.leftJoin(placedChat, eq(placedChat.id, file.chatId))
		.leftJoin(listingChat, chatListingIt)
		.leftJoin(automationRun, eq(automationRun.chatId, file.chatId))
		.leftJoin(bot, eq(bot.id, file.createdByBotId))
		.leftJoin(member, eq(member.id, file.createdByMemberId));

/**
 * The chat that lists a file, joined beside `placedChat`, the chat it was
 * made in: that chat itself, or for an automation's run, the automation's
 * feed.
 */
const listingChat = alias(placedChat, "listing_chat");
const chatListingIt = eq(listingChat.id, sql`coalesce(${placedChat.rootChatId}, ${placedChat.id})`);

const listedWrittenFilesWhere = (scope: SQL | undefined) =>
	Effect.map(
		query((db) =>
			writtenFilesWithCreator(db).where(and(isWritten, scope)).orderBy(desc(file.updatedAt)),
		),
		(rows) =>
			rows.map((row) =>
				toListedWrittenFile(asWritten(row.file), authorOf(row.creator, row.memberCreator)),
			),
	);

/**
 * A file on a message that members can open from a list: a sent attachment or a
 * bot's attachment, in a chat itself rather than in a run listed in one, as
 * only a chat's files are served.
 */
const isListedMessageFile = and(
	inArray(file.kind, ["attachment", "bot_attachment"]),
	isNotNull(file.messageId),
	eq(file.chatId, listingChat.id),
);

/** The files members see listed where `scope` holds: those bots wrote, and those on messages, newest change first. */
const listedWhere = (scope: SQL | undefined) =>
	Effect.map(
		query((db) =>
			db
				.select({
					file,
					creator: { id: bot.id, name: bot.name },
					fileMember: { id: member.id, name: member.name },
				})
				.from(file)
				.leftJoin(placedChat, eq(placedChat.id, file.chatId))
				.leftJoin(listingChat, chatListingIt)
				.leftJoin(message, eq(message.id, file.messageId))
				// The bot that wrote it, or that attached it to its reply.
				.leftJoin(bot, eq(bot.id, sql`coalesce(${file.createdByBotId}, ${message.authorBotId})`))
				.leftJoin(
					member,
					eq(member.id, sql`coalesce(${file.createdByMemberId}, ${file.uploaderId})`),
				)
				.where(and(or(isWritten, isListedMessageFile), scope))
				.orderBy(desc(file.updatedAt)),
		),
		(rows) =>
			rows.map(
				({ file: row, creator, fileMember }): ListedFile =>
					isWrittenKind(row.kind)
						? toListedWrittenFile(asWritten(row), authorOf(creator, fileMember))
						: toListedMessageFile(
								row,
								row.kind === "attachment" ? (fileMember?.name ?? null) : (creator?.name ?? null),
							),
			),
	);

function requiredAttachmentChat(row: FileRow): string {
	if (!row.chatId) throw new Error("An attachment must belong to a chat");
	return row.chatId;
}

const toListedMessageFile = (row: FileRow, author: string | null): ListedMessageFile => ({
	id: row.id,
	chatId: requiredAttachmentChat(row),
	kind: row.kind === "attachment" ? "attachment" : "bot_attachment",
	// A file on a message always has a name, type and size, by `file_source_valid`.
	name: row.name ?? "",
	contentType: row.contentType ?? "",
	size: row.size ?? 0,
	author,
	createdAt: row.createdAt.toISOString(),
	updatedAt: row.updatedAt.toISOString(),
});

/** Versions with the bot that wrote each, for a condition to narrow. */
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

const versionRow = (fileId: string, number: number) =>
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
	of: WrittenFileRow,
	number: number,
	{ versionId, contentType, size, staged }: StoredContent,
	author: { botId: string } | { memberId: string },
) =>
	Effect.andThen(
		query((db) =>
			db.insert(fileVersion).values({
				id: versionId,
				fileId: of.id,
				fileKind: of.kind,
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

const toListedWrittenFile = (row: WrittenFileRow, creator: FileAuthor): ListedWrittenFile => ({
	id: row.id,
	chatId: row.chatId,
	kind: row.kind,
	title: row.name,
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
	...(found.outsideRun && { outsideRun: found.outsideRun }),
	content,
	shownVersion: toListedFileVersion(version, author),
});
