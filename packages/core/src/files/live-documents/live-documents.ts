export * as LiveDocuments from "./live-documents.ts";

import {
	type beforeSyncPayload,
	type Document,
	Hocuspocus,
	IncomingMessage,
	MessageType,
} from "@hocuspocus/server";
import {
	type BotColor,
	type BotEyes,
	type BotShape,
	isEditedLive,
	isRichTextFile,
	type LiveEditorBuiltFor,
	type LiveFileKind,
	MAX_FILE_CONTENT_CHARACTERS,
	MAX_LIVE_DOCUMENT_BYTES,
	type RichTextFileKind,
} from "@sugabots/contracts";
import { type Artboard, type Board, boardFromText, textOfBoard } from "@sugabots/contracts/boards";
import { FileTooLarge } from "@sugabots/contracts/errors/chats";
import {
	DeckHtmlRefused,
	DeckHtmlUnreadable,
	FileContentTooLarge,
	FileStale,
	LiveDocumentUnreadable,
	LiveEditorRefused,
	SuggestionBlocked,
} from "@sugabots/contracts/errors/files";
import { type ActionForbidden, ResourceHidden } from "@sugabots/contracts/errors/proofs";
import {
	BOARD_CHANGE_REFUSED,
	boardFromLive,
	liveBoardChangeRefusal,
	seedLiveBoard,
	writeBoardToLive,
} from "@sugabots/contracts/live-board";
import {
	type EditRequest,
	editRequestIn,
	encodeFileNameChanged,
	LIVE_DOCUMENT_CONTENT,
	LIVE_DOCUMENT_EDIT_REQUESTS,
	LIVE_DOCUMENT_PARTICIPANT,
	LIVE_FILE_SIZE_LIMIT_REACHED,
	type LiveDocumentParticipant,
	liveEditorSchemaNumber,
	suggestionId,
	suggestionsAsAttributes,
	suggestionsFromAttributes,
	writeEditRequest,
} from "@sugabots/contracts/live-document";
import {
	charactersOverEditLimit,
	fileNameFromHeading,
	liveDocumentFromText,
	liveDocumentSchema,
	textWithoutSuggestions,
	withoutSuggestions,
} from "@sugabots/contracts/live-document-text";
import type { Node } from "@tiptap/pm/model";
import {
	prosemirrorToYXmlFragment,
	updateYFragment,
	yXmlFragmentToProseMirrorRootNode,
} from "@tiptap/y-tiptap";
import { and, eq, sql } from "drizzle-orm";
import { Cause, Context, Effect, Exit, Layer } from "effect";
import {
	applyUpdate,
	Doc,
	encodeStateAsUpdate,
	mergeUpdates,
	snapshotContainsUpdate,
	XmlElement,
	type XmlFragment,
	XmlText,
	snapshot as ySnapshot,
} from "yjs";
import { BlobStore } from "../../blob-store/blob-store.ts";
import type { ChatEvent } from "../../chats/events.ts";
import { editRequestsAnsweredBy, editRequestsForTrigger } from "../../chats/turns/turns.ts";
import {
	afterCommit,
	type Database,
	query,
	serviceOperations,
	type Transaction,
	transaction,
} from "../../database/database.ts";
import type { DomainEvents } from "../../database/events/domain-events.ts";
import { bot, file, fileEditRequest, fileLiveState, fileVersion } from "../../database/schema.ts";
import { Ids, isUuid } from "../../ids/ids.ts";
import type { Principal } from "../../principal.ts";
import type { Approved } from "../../proofs/approved.ts";
import type { CanChangeFile } from "../../proofs/can-change-file.ts";
import { type CanEditFile, mayEditFile } from "../../proofs/can-edit-file.ts";
import { proveIsMember } from "../../proofs/is-member.ts";
import type { ReachesFile } from "../../proofs/reaches-file.ts";
import { processLayer, Tier } from "../../tiers.ts";
import { versionContent } from "../versions.ts";
import { readHtml } from "./html-reader.ts";
import { changedTo, type Refused } from "./suggestions.ts";

/**
 * A file members edit live while it is being edited: its live document, one
 * copy held in this process that every editor changes at once. Members
 * reach it over a socket from the editor, and a bot's file tools change it
 * here, so neither waits for the other and both see each other's work as it
 * lands. One process holds one of these, so every editor of a file changes
 * the same copy.
 *
 * What the copy holds, and how it is read and written as text, is the
 * file's kind's: markdown, deck HTML or board JSON. Every method reads
 * the kind from the file's row, which the editor's kind comes from too:
 * content written as another kind would be deleted by every editor, whose
 * schema can't hold it.
 *
 * A file becomes live the first time a member opens it, starting from its
 * last version. PostgreSQL keeps its shared state with the file. A bot's
 * change commits that state with its receipt, and each new version is
 * the live document's text as the change left it (see `files.ts`).
 */
export interface Interface {
	/** Reads an opened board for an artboard read. */
	readonly boardForBots: <P, F>(reach: ReachesFile<P, F>) => Effect.Effect<Board | undefined>;
	readonly editBoard: <P, F, E>(
		edit: CanEditFile<P, F>,
		change: (board: Board) => Effect.Effect<Board, E, Database>,
	) => Effect.Effect<void, E | FileTooLarge | ResourceHidden>;
	readonly swapArtboardRevision: <P, F>(
		edit: CanEditFile<P, F>,
		artboardId: string,
		from: string,
		to: string,
	) => Effect.Effect<void, FileTooLarge | FileStale | ResourceHidden>;
	/** Called under the file row lock. Commits the live change with the next version and receipt. */
	readonly changeBoard: <P, F, E>(
		canChange: CanChangeFile<P, F>,
		change: (board: Board) => Effect.Effect<{ board: Board; artboard?: Artboard }, E, Database>,
	) => Effect.Effect<
		{ text: string; artboard?: Artboard } | undefined,
		E | FileTooLarge,
		Transaction
	>;

	/** Publishes the new name to connected editors once the file write commits. */
	readonly notifyNameChanged: (fileId: string, title: string) => Effect.Effect<void>;
	readonly showEditRequest: <P, F>(
		edit: CanEditFile<P, F>,
		messageId: string,
		botId: string,
		instruction: string,
	) => Effect.Effect<void, ResourceHidden | DeckHtmlUnreadable>;
	readonly settleEditRequests: DomainEvents.Handler<ChatEvent>;
	/**
	 * Joins a member to the live document they reach, read-only unless they may change it,
	 * from an editor built for `builtFor`, which starts from the file's last
	 * version if nobody has opened it before. The participant receives frames
	 * from the member and sends replies through `outgoing`. The caller rechecks
	 * access and calls `leave` if the member's read or write permission changes. Fails with
	 * `ResourceHidden` for a file of a kind members don't edit live, with
	 * `LiveEditorRefused` for an editor built for another schema or kind of
	 * file than this one's, or that says nothing of what it was built for
	 * (`undefined`), `DeckHtmlUnreadable` for an unreadable deck, or
	 * `FileTooLarge` when the initial live document exceeds the storage limit.
	 */
	readonly join: <P, F>(
		reach: ReachesFile<P, F>,
		builtFor: LiveEditorBuiltFor | undefined,
		outgoing: Outgoing,
	) => Effect.Effect<
		Participant,
		ActionForbidden | ResourceHidden | LiveEditorRefused | DeckHtmlUnreadable | FileTooLarge
	>;
	/**
	 * The live document as a bot reads it: board JSON, or a document's markdown
	 * or a deck's HTML without pending suggestions.
	 * `undefined` if it has none. Fails with `LiveDocumentUnreadable` for a
	 * live deck holding what no deck can, which can't be written as a deck's
	 * HTML.
	 */
	readonly textForBots: <P, F>(
		reach: ReachesFile<P, F>,
	) => Effect.Effect<string | undefined, LiveDocumentUnreadable>;
	/**
	 * The file's live document as members see it until somebody accepts a
	 * suggestion pending in it, as a file it is saved as draws it; or, when
	 * nobody has opened it, the document its last version opens as. Fails
	 * with `ResourceHidden` for a file without a rich-text editor, with
	 * `LiveDocumentUnreadable` for a document that cannot be read whole, and
	 * with `DeckHtmlUnreadable` for a last version whose HTML can't be read
	 * whole.
	 */
	readonly documentAsShown: <P, F>(
		reach: ReachesFile<P, F>,
	) => Effect.Effect<Node, ResourceHidden | LiveDocumentUnreadable | DeckHtmlUnreadable>;
	/**
	 * Changes the file's live document as `change` asks, for the bot the
	 * approved call is made by, showing it to the members in the document:
	 * `change` is given the document as `textForBots` gives it, and returns
	 * that text changed. Only what it changed is written. Every block it left
	 * as it was stays as the document holds it, even where its text can't
	 * say all of that, and what members are typing elsewhere is kept. A
	 * failed change leaves the document untouched. Returns `undefined` if
	 * the file has no live document.
	 *
	 * When the turn is answering an edit request for this file, its change waits
	 * as a suggestion for members to accept or undo. A request that steers the
	 * turn applies to changes planned after the model reads it.
	 *
	 * Refused, changing nothing: with `SuggestionBlocked` for an edit that would
	 * overwrite a pending suggestion or a change that cannot be suggested, `DeckHtmlRefused` for a deck's HTML that says
	 * nothing or can't be read whole, `LiveDocumentUnreadable` when the
	 * document holds what this version can't read, which a change would
	 * lose, and `FileContentTooLarge` for a change that would take its text
	 * past the most a file holds, or `FileTooLarge` for a change that would
	 * exceed the stored live document's byte limit. The file stays locked
	 * until the transaction that records the write completes.
	 */
	readonly rewrite: <P, F, X, E>(
		canChange: CanChangeFile<P, F>,
		approved: Approved<P, X, [F], "files.write" | "files.edit">,
		change: (text: string) => Effect.Effect<PreparedRewrite<E>, E>,
		renaming: boolean,
	) => Effect.Effect<
		Rewritten | undefined,
		| E
		| SuggestionBlocked
		| DeckHtmlRefused
		| LiveDocumentUnreadable
		| FileContentTooLarge
		| FileTooLarge,
		Transaction
	>;
}

export class Service extends Context.Service<Service, Interface>()("@sugabots/core/LiveDocuments") {
	declare readonly [Tier]: "process";
}

export const make = Effect.gen(function* () {
	const operation = yield* serviceOperations<Interface>("LiveDocuments");
	const blobs = yield* BlobStore.Service;
	const ids = yield* Ids.Service;
	const layerScope = yield* Effect.scope;
	// The sync layer's hooks are promises, and run with the services this was built with.
	const runPromise = Effect.runPromiseWith(yield* Effect.context<Database>());

	const loaded = new Map<string, Document>();
	// A server writer marks the open document under the file lock, before taking its copy.
	// The next member edit reads what committed under that same lock, including after a rollback.
	const pendingServerWrites = new WeakSet<Document>();
	const notifyNameChanged = (id: string, title: string) =>
		afterCommit(
			Effect.sync(() =>
				loaded
					.get(id)
					?.broadcastStateless(encodeFileNameChanged({ type: "file-name-changed", title })),
			),
		);
	const unsaved = new Map<string, Uint8Array>();
	const lockFile = (id: string) =>
		query((db) =>
			db
				.select({
					id: file.id,
					title: file.title,
					titleFollowsContent: file.titleFollowsContent,
					currentVersion: file.currentVersion,
					kind: file.kind,
				})
				.from(file)
				.where(eq(file.id, id))
				.for("update"),
		);
	const stored = (id: string) =>
		query((db) =>
			db
				.select({ state: fileLiveState.state })
				.from(fileLiveState)
				.where(eq(fileLiveState.fileId, id)),
		).pipe(Effect.map(([row]) => row?.state));
	const snapshot = (id: string) =>
		Effect.gen(function* () {
			const state = yield* stored(id);
			const open = loaded.get(id);
			const pending = unsaved.get(id);
			if (!state && !open && !pending) return undefined;
			const copy = new Doc();
			if (state) applyUpdate(copy, state);
			if (pending) applyUpdate(copy, pending);
			if (open) applyUpdate(copy, encodeStateAsUpdate(open));
			return copy;
		});
	const snapshotForWrite = (id: string) => {
		const open = loaded.get(id);
		if (open) pendingServerWrites.add(open);
		return snapshot(id);
	};
	const save = (id: string, bytes: Uint8Array) => {
		const state = Buffer.from(bytes);
		if (bytes.byteLength > MAX_LIVE_DOCUMENT_BYTES) {
			// A legacy document may already have shrunk in the editor since its last save.
			const tooLarge = new FileTooLarge({ maxSize: MAX_LIVE_DOCUMENT_BYTES });
			const open = loaded.get(id);
			if (open && bytes.byteLength > encodeStateAsUpdate(open).byteLength)
				return Effect.fail(tooLarge);
			return query((db) =>
				db
					.update(fileLiveState)
					.set({ state })
					.where(
						and(
							eq(fileLiveState.fileId, id),
							sql`octet_length(${fileLiveState.state}) >= ${bytes.byteLength}`,
						),
					)
					.returning({ id: fileLiveState.fileId }),
			).pipe(Effect.flatMap(([updated]) => (updated ? Effect.void : Effect.fail(tooLarge))));
		}
		return query((db) =>
			db
				.insert(fileLiveState)
				.values({ fileId: id, state })
				.onConflictDoUpdate({ target: fileLiveState.fileId, set: { state } }),
		).pipe(Effect.asVoid);
	};
	// After an editor unloads, snapshotForWrite still includes its last failed save.
	const saveEditor = (id: string, document: Doc | undefined) =>
		transaction(
			Effect.gen(function* () {
				const [row] = yield* lockFile(id);
				if (!row) {
					unsaved.delete(id);
					return;
				}
				const copy = yield* snapshotForWrite(id);
				if (!copy) return;
				if (document) applyUpdate(copy, encodeStateAsUpdate(document));
				if (isRichTextFile(row) && (yield* removeDeletedRequests(id, copy))) {
					yield* publish(id, copy);
				} else {
					yield* save(id, encodeStateAsUpdate(copy));
				}
				if (row.titleFollowsContent && isRichTextFile(row)) {
					const reading = read(copy, row.kind);
					if (reading.outcome === "whole") {
						const title = fileNameFromHeading(withoutSuggestions(reading.content));
						if (title !== row.title) {
							yield* query((db) => db.update(file).set({ title }).where(eq(file.id, id)));
							yield* notifyNameChanged(id, title);
						}
					}
				}
				yield* afterCommit(
					Effect.sync(() => {
						unsaved.delete(id);
					}),
				);
			}),
		).pipe(
			Effect.onError(() =>
				Effect.sync(() => {
					if (!document) return;
					const update = encodeStateAsUpdate(document);
					const previous = unsaved.get(id);
					unsaved.set(id, previous ? mergeUpdates([previous, update]) : update);
				}),
			),
		);
	const publish = (id: string, copy: Doc, author?: Author) =>
		Effect.gen(function* () {
			const state = encodeStateAsUpdate(copy);
			yield* save(id, state);
			yield* afterCommit(
				Effect.sync(() => {
					const open = loaded.get(id);
					if (!open) return;
					applyUpdate(open, state);
					if (author) {
						const shown: LiveDocumentParticipant = {
							name: author.name,
							color: BOT_CARET_COLOR,
							bot: author.look,
						};
						open.awareness.setLocalState({ [LIVE_DOCUMENT_PARTICIPANT]: shown });
					}
				}),
			);
		});
	/** Chat keeps the edit request even if its status cannot fit in the live document. */
	const publishRequestStatus = (id: string, document: Doc) =>
		publish(id, document).pipe(
			Effect.as(true),
			Effect.catchTag("FileTooLarge", () => Effect.succeed(false)),
		);
	const hocuspocus = yield* Effect.acquireRelease(
		Effect.sync(
			() =>
				new Hocuspocus<JoinContext>({
					quiet: true,
					// One socket carries one file: the one its caller proved the member reaches.
					onConnect: async ({ documentName, context, connectionConfig }) => {
						connectionConfig.readOnly = context.readOnly;
						if (documentName !== context.fileId) throw new Error("Not this socket's file");
					},
					onLoadDocument: async ({ documentName, document }) => {
						await runPromise(
							transaction(
								Effect.gen(function* () {
									if (!(yield* lockFile(documentName)).length) throw new Error("File was deleted");
									const copy = yield* snapshot(documentName);
									if (!copy) throw new Error("File has no live state");
									applyUpdate(document, encodeStateAsUpdate(copy));
									loaded.set(documentName, document);
									document.on("destroy", () => {
										if (loaded.get(documentName) === document) loaded.delete(documentName);
									});
								}),
							),
						);
					},
					beforeSync: async (sync) => {
						const { connection, document, payload, type } = sync;
						if (connection.readOnly || (type !== SYNC_STEP_2 && type !== SYNC_UPDATE)) return;
						if (
							sync.context.kind !== "board" &&
							type === SYNC_STEP_2 &&
							payload.byteLength <= MAX_LIVE_DOCUMENT_BYTES &&
							snapshotContainsUpdate(ySnapshot(document), payload)
						)
							return;
						if (!pendingServerWrites.has(document)) {
							applyMemberUpdate(sync);
							return;
						}
						// Apply the member edit before releasing the lock so the next writer sees it.
						await runPromise(
							transaction(
								Effect.gen(function* () {
									if (!(yield* lockFile(document.name)).length) {
										connection.readOnly = true;
										return;
									}
									const state = yield* stored(document.name);
									if (state) applyUpdate(document, state);
									pendingServerWrites.delete(document);
									applyMemberUpdate(sync);
								}),
							),
						);
					},
					onStoreDocument: ({ documentName, document }) =>
						runPromise(saveEditor(documentName, document)),
				}),
		),
		(instance) =>
			Effect.gen(function* () {
				const open = new Map(instance.documents);
				instance.closeConnections();
				instance.flushPendingStores();
				// The sync layer starts its stores without waiting. Try every file before reporting
				// failures, including database defects and writes buffered after the last editor left.
				const saves = yield* Effect.forEach(new Set([...open.keys(), ...unsaved.keys()]), (id) =>
					Effect.exit(saveEditor(id, open.get(id))),
				);
				const failures = saves.filter(Exit.isFailure).map((save) => save.cause);
				if (failures.length)
					return yield* Effect.failCause(failures.reduce(Cause.combine)).pipe(Effect.orDie);
			}),
	);

	/**
	 * The file `fileId`, by the id its row has, with its kind, when it is one
	 * members edit live; `undefined` otherwise.
	 */
	const liveFile = (fileId: string) =>
		Effect.gen(function* () {
			if (!isUuid(fileId)) return undefined;
			const [row] = yield* query((db) =>
				db.select({ id: file.id, kind: file.kind }).from(file).where(eq(file.id, fileId)),
			);
			return row && isEditedLive(row) ? row : undefined;
		});

	const lockLiveFile = (id: string) =>
		Effect.gen(function* () {
			const [row] = isUuid(id) ? yield* lockFile(id) : [];
			if (!row || !isEditedLive(row)) return yield* new ResourceHidden({ resource: "file" });
			return row;
		});

	/** The text stored in the current numbered version. */
	const lastVersionText = (id: string) =>
		Effect.gen(function* () {
			const [version] = yield* query((db) =>
				db
					.select({ id: fileVersion.id })
					.from(fileVersion)
					.innerJoin(file, eq(file.id, fileVersion.fileId))
					.where(and(eq(fileVersion.fileId, id), eq(fileVersion.number, file.currentVersion))),
			);
			if (!version) return yield* Effect.die(new Error(`File ${id} has no current version`));
			return yield* versionContent(blobs, id, version.id);
		});

	const lastVersionOpened = ({ id, kind }: LiveFile) =>
		lastVersionText(id).pipe(Effect.flatMap((text) => opened(kind, text)));

	/** How members in the document see the bot making a change, and which edit requests its turn answers. */
	const authorOf = (principal: Principal, fileId: string) =>
		Effect.gen(function* () {
			if (principal._tag !== "BotForAsker" && principal._tag !== "AutomationRun") {
				return yield* Effect.die(new Error("Only a bot in a turn changes a live document"));
			}
			const [row] = yield* query((db) =>
				db
					.select({ name: bot.name, color: bot.color, eyes: bot.eyes, shape: bot.shape })
					.from(bot)
					.where(eq(bot.id, principal.bot)),
			);
			if (!row) {
				return yield* Effect.die(new Error(`Bot ${principal.bot} changed a file but has no row`));
			}
			const author: Author = {
				botId: principal.bot,
				name: row.name,
				look: { color: row.color, eyes: row.eyes, shape: row.shape },
				answering: (yield* editRequestsAnsweredBy(principal.turn))
					.filter((request) => request.fileId === fileId)
					.map((request) => request.messageId),
			};
			return author;
		});

	/** A bot is in the document only while it writes, so its name goes soon after. */
	const hideBotLater = (fileId: string) =>
		Effect.sleep(BOT_SHOWN_FOR).pipe(
			Effect.andThen(
				Effect.sync(() => hocuspocus.documents.get(fileId)?.awareness.setLocalState(null)),
			),
		);

	const editBoard = <P, F, E>(
		edit: CanEditFile<P, F>,
		change: (board: Board, version: number) => Effect.Effect<Board, E, Database>,
	) =>
		transaction(
			Effect.gen(function* () {
				const row = yield* lockLiveFile(edit.reach.file.value);
				if (row.kind !== "board") return yield* new ResourceHidden({ resource: "file" });
				const copy = yield* snapshotForWrite(row.id);
				const board = copy ? boardFromLive(copy) : boardFromText(yield* lastVersionText(row.id));
				const changed = yield* change(board, row.currentVersion);
				const document = copy ?? new Doc();
				if (copy) writeBoardToLive(copy, changed);
				else seedLiveBoard(document, changed);
				yield* publish(row.id, document);
			}),
		);
	return Service.of({
		notifyNameChanged,
		showEditRequest: (edit, messageId, botId, instruction) =>
			operation(
				"showEditRequest",
				transaction(
					Effect.gen(function* () {
						const found = yield* lockLiveFile(edit.reach.file.value);
						if (!isRichTextFile(found)) return yield* new ResourceHidden({ resource: "file" });
						let document = yield* snapshotForWrite(found.id);
						if (!document) {
							document = new Doc();
							prosemirrorToYXmlFragment(yield* lastVersionOpened(found), fragmentOf(document));
						}
						const requests = document.getMap<EditRequest>(LIVE_DOCUMENT_EDIT_REQUESTS);
						if (requests.has(messageId)) return;
						const [author] = yield* query((db) =>
							db.select({ name: bot.name }).from(bot).where(eq(bot.id, botId)),
						);
						if (!author) return yield* new ResourceHidden({ resource: "bot" });
						writeEditRequest(requests, messageId, {
							instruction,
							bot: author.name,
							answered: false,
						});
						yield* publishRequestStatus(found.id, document);
					}),
				),
			),
		settleEditRequests: (events) =>
			operation(
				"settleEditRequests",
				Effect.gen(function* () {
					for (const event of events) {
						const ended =
							event._tag === "TurnCompleted" ||
							event._tag === "TurnInterrupted" ||
							event._tag === "TurnStayedSilent" ||
							(event._tag === "TurnFailed" && !event.willRetry);
						const requests = ended
							? yield* editRequestsAnsweredBy(event.turnId)
							: event._tag === "TurnAbandoned"
								? yield* editRequestsForTrigger(
										event.botId,
										event.chatId,
										event.triggerMessageId,
										[],
									)
								: [];
						for (const { fileId, messageId } of requests) {
							const [row] = yield* lockFile(fileId);
							if (!row || !isRichTextFile(row)) continue;
							const document = yield* snapshotForWrite(fileId);
							if (!document || !markAnswered(document, [messageId])) continue;
							if (yield* publishRequestStatus(fileId, document)) continue;
							// When there is no room to mark it answered, clear its waiting status.
							document.getMap(LIVE_DOCUMENT_EDIT_REQUESTS).delete(messageId);
							yield* publishRequestStatus(fileId, document);
						}
					}
				}),
			),

		join: (reach, builtFor, outgoing) =>
			operation(
				"join",
				Effect.gen(function* () {
					yield* proveIsMember(reach.principal);
					const { id: fileId, kind } = yield* transaction(
						Effect.gen(function* () {
							const row = yield* lockLiveFile(reach.file.value);
							// An incompatible editor would delete content outside its schema during sync.
							if (
								builtFor?.schema !== liveEditorSchemaNumber(row.kind) ||
								builtFor.kind !== row.kind
							)
								return yield* new LiveEditorRefused();
							const copy = yield* snapshotForWrite(row.id);
							if (copy) {
								if (isRichTextFile(row) && (yield* removeDeletedRequests(row.id, copy)))
									yield* publish(row.id, copy);
								return row;
							}
							const seed = new Doc();
							const text = yield* lastVersionText(row.id);
							if (row.kind === "board") seedLiveBoard(seed, boardFromText(text));
							else prosemirrorToYXmlFragment(yield* opened(row.kind, text), fragmentOf(seed));
							yield* save(row.id, encodeStateAsUpdate(seed));
							return row;
						}),
					);
					let open = true;
					const client = hocuspocus.handleConnection(
						{
							send: (data) => {
								if (!(data instanceof Uint8Array))
									throw new Error("Live documents send bytes only");
								if (presenceFits(data, MAX_PRESENCE_SNAPSHOT_BYTES)) outgoing.send(data);
							},
							close: () => {
								open = false;
								outgoing.close();
							},
							get readyState() {
								return open ? SOCKET_OPEN : SOCKET_CLOSED;
							},
						},
						new Request(`http://live.invalid/${fileId}`),
						{ fileId, kind, readOnly: !mayEditFile(reach) },
					);
					return {
						receive: (bytes: Uint8Array) => {
							if (open && presenceFits(bytes, MAX_PRESENCE_UPDATE_BYTES))
								client.handleMessage(bytes);
						},
						leave: () => {
							open = false;
							client.handleClose();
						},
					};
				}),
			),

		textForBots: (reach) =>
			operation(
				"textForBots",
				Effect.gen(function* () {
					const found = yield* liveFile(reach.file.value);
					if (!found) return undefined;
					const document = yield* snapshot(found.id);
					if (!document) return undefined;
					if (found.kind === "board") return textOfBoard(boardFromLive(document));
					const live = read(document, found.kind);
					if (live.outcome === "notADeck") {
						return yield* new LiveDocumentUnreadable({ reason: "notADeck" });
					}
					return textWithoutSuggestions(live.content);
				}),
			),

		documentAsShown: (reach) =>
			operation(
				"documentAsShown",
				Effect.gen(function* () {
					const found = yield* liveFile(reach.file.value);
					if (!found || !isRichTextFile(found))
						return yield* new ResourceHidden({ resource: "file" });
					const document = yield* snapshot(found.id);
					if (!document) return yield* lastVersionOpened(found);
					const live = read(document, found.kind);
					if (live.outcome === "notADeck") {
						return yield* new LiveDocumentUnreadable({ reason: "notADeck" });
					}
					if (live.outcome === "partly")
						return yield* new LiveDocumentUnreadable({ reason: "partlyReadable" });
					return withoutSuggestions(live.content);
				}),
			),

		boardForBots: (reach) =>
			operation(
				"boardForBots",
				Effect.gen(function* () {
					const row = yield* liveFile(reach.file.value);
					if (row?.kind !== "board") return undefined;
					const copy = yield* snapshot(row.id);
					return copy && boardFromLive(copy);
				}),
			),
		editBoard: (edit, change) => operation("editBoard", editBoard(edit, change)),
		swapArtboardRevision: (edit, artboardId, from, to) =>
			operation(
				"swapArtboardRevision",
				editBoard(edit, (currentBoard, currentVersion) =>
					Effect.gen(function* () {
						const artboard = currentBoard.artboards.find((current) => current.id === artboardId);
						if (!artboard) return yield* new ResourceHidden({ resource: "file" });
						if (artboard.revision !== from) return yield* new FileStale({ currentVersion });
						return {
							...currentBoard,
							artboards: currentBoard.artboards.map((current) =>
								current.id === artboardId ? { ...current, revision: to } : current,
							),
						};
					}),
				),
			),
		changeBoard: (canChange, change) =>
			operation(
				"changeBoard",
				Effect.gen(function* () {
					const id = canChange.reach.file.value;
					const copy = yield* snapshotForWrite(id);
					const before = copy ? boardFromLive(copy) : boardFromText(yield* lastVersionText(id));
					const changed = yield* change(before);
					const text = textOfBoard(changed.board);
					if (text === textOfBoard(before)) return undefined;
					if (!copy) return { ...changed, text };
					writeBoardToLive(copy, changed.board);
					yield* publish(id, copy);
					return { ...changed, text: textOfBoard(boardFromLive(copy)) };
				}),
			),
		rewrite: (canChange, approved, change, renaming) =>
			operation(
				"rewrite",
				Effect.gen(function* () {
					const [found] = yield* lockFile(canChange.reach.file.value);
					if (!found || !isRichTextFile(found)) return undefined;
					const document = yield* snapshotForWrite(found.id);
					if (!document) return undefined;
					const author = yield* authorOf(approved.principal.value, found.id);
					const unique = yield* ids.next;
					const live = read(document, found.kind);
					if (live.outcome === "notADeck") return yield* refusalFor("notADeck");
					const text = textWithoutSuggestions(live.content);
					const prepared = yield* change(text);
					if (live.outcome === "partly") return yield* refusalFor("partlyReadable");
					const rewriting = rewriteIn(
						document,
						found.kind,
						author,
						unique,
						live.content,
						text,
						prepared.content,
						renaming,
					);
					if ("refused" in rewriting) return yield* refusalFor(rewriting.refused);
					if (rewriting.outcome === "unchanged")
						return { ...rewriting, embeddedPictureAltTexts: [] };
					yield* publish(found.id, document, author);
					yield* prepared.keepImages;
					yield* Effect.forkIn(hideBotLater(found.id), layerScope);
					return { ...rewriting, embeddedPictureAltTexts: prepared.embeddedPictureAltTexts };
				}),
			),
	});
});

export const layerNoDeps = processLayer(Layer.effect(Service, make));

/** Needs only the database, the blob store and ids, which the server provides. */
export const layer = layerNoDeps;

const removeDeletedRequests = (fileId: string, document: Doc) =>
	Effect.gen(function* () {
		const entries = document.getMap<EditRequest>(LIVE_DOCUMENT_EDIT_REQUESTS);
		const waiting = [...entries].filter(([, request]) => request?.answered === false);
		if (!waiting.length) return false;
		const rows = yield* query((db) =>
			db
				.select({ id: fileEditRequest.messageId })
				.from(fileEditRequest)
				.where(eq(fileEditRequest.fileId, fileId)),
		);
		const existing = new Set(rows.map(({ id }) => id));
		const removed = waiting.filter(([id]) => !existing.has(id));
		for (const [id] of removed) entries.delete(id);
		return removed.length > 0;
	});

function markAnswered(document: Doc, ids: readonly string[]) {
	let changed = false;
	const entries = document.getMap<EditRequest>(LIVE_DOCUMENT_EDIT_REQUESTS);
	for (const id of ids) {
		const entry = editRequestIn(id, entries.get(id));
		if (entry && !entry.answered) {
			writeEditRequest(entries, id, { ...entry, answered: true });
			changed = true;
		}
	}
	return changed;
}

/** Where a live document's bytes for a member go. */
export interface Outgoing {
	readonly send: (bytes: Uint8Array) => void;
	readonly close: () => void;
}

/** A member in a live document, for as long as their socket is open. */
export interface Participant {
	/** Takes what the member's editor sent. */
	readonly receive: (bytes: Uint8Array) => void;
	/** Takes them out of the document, as when their socket closes. */
	readonly leave: () => void;
}

export interface PreparedRewrite<E> {
	readonly content: string;
	readonly keepImages: Effect.Effect<void, E>;
	/** The alt text of inserted pictures that read back as image nodes, in insertion order. */
	readonly embeddedPictureAltTexts: readonly string[];
}

/**
 * What `rewrite` did, with the live document's text after it: `written`
 * into the document; `suggested` to the members in it, so the document
 * reads as it did; or `unchanged`, because the change asked for nothing, or
 * asked for only what the document can't hold.
 */
export interface Rewritten {
	readonly outcome: "written" | "suggested" | "unchanged";
	readonly text: string;
	/** The alt text of each picture the change embedded; none when it left the document unchanged. */
	readonly embeddedPictureAltTexts: readonly string[];
}

/**
 * The bot a change is shown as coming from: its name and the look to draw
 * it with beside the members, and the ids of the edit request messages its turn
 * answers, which decide whether its change is made or suggested.
 */
interface Author {
	readonly botId: string;
	readonly name: string;
	readonly look: { readonly color: BotColor; readonly eyes: BotEyes; readonly shape: BotShape };
	readonly answering: readonly string[];
}

/** Why a rewrite changed nothing, as a refusal: what `refusalFor` makes the failure of. */
type Refusal = Refused | LiveDocumentUnreadable["reason"] | "tooLarge" | "title";

interface JoinContext {
	readOnly: boolean;
	fileId: string;
	kind: LiveFileKind;
}

interface LiveFile {
	readonly id: string;
	readonly kind: RichTextFileKind;
}

/**
 * `text`, a file's last version, as the live document it opens as (see
 * `liveDocumentFromText`): fails with `DeckHtmlUnreadable` for a deck's HTML
 * that can't be read whole.
 */
const opened = (kind: RichTextFileKind, text: string): Effect.Effect<Node, DeckHtmlUnreadable> =>
	Effect.suspend(() => {
		try {
			return Effect.succeed(liveDocumentFromText(kind, text, readHtml));
		} catch (error) {
			if (error instanceof DeckHtmlUnreadable) return Effect.fail(error);
			throw error;
		}
	});

/**
 * Apply `wanted` to `document`, a live document of `kind`, by `author`, as
 * `rewrite` says: as a suggestion with an id made from `unique` when the
 * author's turn answers an edit request recorded for this file, which is then
 * marked answered. Changes nothing when the change is refused.
 */
function rewriteIn(
	document: Doc,
	kind: RichTextFileKind,
	author: Author,
	unique: string,
	live: Node,
	text: string,
	wanted: string,
	renaming: boolean,
): Pick<Rewritten, "outcome" | "text"> | { readonly refused: Refusal } {
	const request = author.answering.length > 0;
	if (request && renaming) return { refused: "title" };
	const after = changedTo(
		live,
		wanted,
		request
			? {
					suggestionId: suggestionId(unique, {
						kind: "bot",
						botId: author.botId,
						name: author.name,
					}),
				}
			: "edit",
	);
	if (after.outcome === "unchanged") return { outcome: "unchanged", text };
	if (after.outcome === "refused") return { refused: after.reason };
	// What is made becomes the file's next version, which may hold only so much.
	if (
		after.outcome === "made" &&
		textWithoutSuggestions(after.document).length > MAX_FILE_CONTENT_CHARACTERS
	) {
		return { refused: "tooLarge" };
	}
	updateYFragment(document, fragmentOf(document), suggestionsAsAttributes(after.document), {
		mapping: new Map(),
		isOMark: new Map(),
	});
	markAnswered(document, author.answering);
	const written = read(document, kind);
	if (written.outcome === "notADeck") {
		throw new Error(`A rewrite left the live deck holding what no deck can`);
	}
	return {
		outcome: after.outcome === "suggested" ? "suggested" : "written",
		text: textWithoutSuggestions(written.content),
	};
}

/** Why a rewrite was refused, as the failure the bot hears. */
function refusalFor(
	refused: Refusal,
): Effect.Effect<
	never,
	SuggestionBlocked | DeckHtmlRefused | LiveDocumentUnreadable | FileContentTooLarge
> {
	switch (refused) {
		case "pendingMove":
		case "pendingSuggestion":
		case "slideOrder":
		case "title":
			return Effect.fail(new SuggestionBlocked({ reason: refused }));
		case "unmarkable":
			return Effect.fail(new SuggestionBlocked());
		case "partlyReadable":
		case "notADeck":
			return Effect.fail(new LiveDocumentUnreadable({ reason: refused }));
		case "tooLarge":
			return Effect.fail(new FileContentTooLarge({ maxCharacters: MAX_FILE_CONTENT_CHARACTERS }));
		default:
			return Effect.fail(new DeckHtmlRefused({ reason: refused }));
	}
}

const fragmentOf = (document: Doc) => document.getXmlFragment(LIVE_DOCUMENT_CONTENT);

// The two y-protocols/sync message types carrying document updates.
const SYNC_STEP_2 = 1;
const SYNC_UPDATE = 2;

function applyMemberUpdate({
	connection,
	document,
	context,
	payload,
}: beforeSyncPayload<JoinContext>) {
	if (connection.readOnly) return;
	const refusal = memberUpdateRefusal(document, context.kind, payload);
	if (refusal) {
		// Queued edits from this editor can depend on the rejected update. It rejoins with a fresh document.
		connection.readOnly = true;
		connection.sendStateless(refusal);
		return;
	}
	// Hocuspocus awaits beforeSync. Apply the checked update before another editor can check
	// against the same state. Hocuspocus then reapplies it idempotently and acknowledges it.
	applyUpdate(document, payload, { source: "connection", connection });
}

function memberUpdateRefusal(
	document: Doc,
	kind: LiveFileKind,
	update: Uint8Array,
): string | undefined {
	const state = encodeStateAsUpdate(document);
	const byteLimit = Math.max(MAX_LIVE_DOCUMENT_BYTES, state.byteLength);
	if (update.byteLength > byteLimit) return LIVE_FILE_SIZE_LIMIT_REACHED;
	const copy = new Doc();
	applyUpdate(copy, state);
	if (kind === "board") {
		try {
			applyUpdate(copy, update);
			if (encodeStateAsUpdate(copy).byteLength > byteLimit) return LIVE_FILE_SIZE_LIMIT_REACHED;
			if (copy.store.pendingStructs || copy.store.pendingDs) return BOARD_CHANGE_REFUSED;
			return liveBoardChangeRefusal(boardFromLive(document), boardFromLive(copy))
				? BOARD_CHANGE_REFUSED
				: undefined;
		} catch {
			return BOARD_CHANGE_REFUSED;
		}
	}
	const content = fragmentOf(copy);
	let changesContent = false;
	content.observeDeep(() => {
		changesContent = true;
	});
	applyUpdate(copy, update);
	// Reading through the editor schema drops unknown nodes from the copy.
	// Measure everything that would be stored, including suggestions and the edit request map, first.
	if (encodeStateAsUpdate(copy).byteLength > byteLimit) return LIVE_FILE_SIZE_LIMIT_REACHED;
	if (!changesContent) return undefined;
	const after = acceptedTextInCopy(content, kind);
	if (after === undefined) return undefined;
	return charactersOverEditLimit(after, () => {
		const before = new Doc();
		applyUpdate(before, state);
		return acceptedTextInCopy(fragmentOf(before), kind);
	}) > 0
		? LIVE_FILE_SIZE_LIMIT_REACHED
		: undefined;
}

function acceptedTextInCopy(content: XmlFragment, kind: RichTextFileKind): string | undefined {
	const node = readContentInCopy(content, kind);
	if (kind === "slides" && !fitsSchema(node)) return undefined;
	return textWithoutSuggestions(node);
}

const readContentInCopy = (content: XmlFragment, kind: RichTextFileKind) =>
	suggestionsFromAttributes(yXmlFragmentToProseMirrorRootNode(content, liveDocumentSchema(kind)));

/**
 * What a live document's content reads as, told apart so that each caller
 * acts on each:
 *
 * - `whole`: all of it, as its kind's schema holds it.
 * - `partly`: what reading could make of it, which a write would lose the
 *   rest of: reading deleted what the schema can't hold, such as a block
 *   written by a newer version of Sugabots, or what is left isn't what the
 *   schema allows, as a document holding no block. A document's markdown can
 *   still be written from it.
 * - `notADeck`: a deck's content that isn't what a deck's schema allows, as
 *   a document's blocks read as a deck, which no deck's HTML can be written
 *   from.
 */
type LiveContent =
	| { readonly outcome: "whole" | "partly"; readonly content: Node }
	| { readonly outcome: "notADeck" };

/**
 * The content of a live document of `kind` (see `LiveContent`), with what is
 * suggested for whole blocks marked on them as the document carries it.
 *
 * Reading shared content deletes whatever this schema cannot hold, such as a
 * block written by a newer version of Sugabots, or all of it when read as
 * another kind. So it is read from a copy, which is thrown away, and the
 * document itself keeps everything.
 */
function read(document: Doc, kind: RichTextFileKind): LiveContent {
	const copy = new Doc();
	applyUpdate(copy, encodeStateAsUpdate(document));
	const shared = copy.getXmlFragment(LIVE_DOCUMENT_CONTENT);
	const before = sizeOf(shared);
	const content = readContentInCopy(shared, kind);
	const after = sizeOf(shared);
	const lost = after.blocks !== before.blocks || after.text !== before.text;
	const fits = fitsSchema(content);
	if (kind === "slides" && !fits) return { outcome: "notADeck" };
	return { outcome: lost || !fits ? "partly" : "whole", content };
}

/**
 * Whether content read from a live document is what its schema allows.
 * Reading deletes a block that doesn't fit where it stands, but takes the
 * blocks at the top as they come: a document's paragraphs read as a deck
 * come out whole, where only slides belong, and would be written back as
 * slides.
 */
function fitsSchema(content: Node): boolean {
	try {
		content.check();
		return true;
	} catch {
		return false;
	}
}

/** How many blocks and how much text shared content holds, which reading it must not change. */
function sizeOf(shared: XmlFragment | XmlElement): { blocks: number; text: number } {
	let [blocks, text] = [0, 0];
	for (const child of shared.toArray()) {
		if (child instanceof XmlText) text += child.length;
		if (!(child instanceof XmlElement)) continue;
		const within = sizeOf(child);
		blocks += 1 + within.blocks;
		text += within.text;
	}
	return { blocks, text };
}

/** The caret colour bots are shown with. */
const BOT_CARET_COLOR = "#0d9488";

/** How long members see a bot's name in the document after it writes. */
const BOT_SHOWN_FOR = "6 seconds";

const MAX_PRESENCE_UPDATE_BYTES = 8 * 1024;
// A join sends every caret together. If they don't fit, individual presence updates still follow.
const MAX_PRESENCE_SNAPSHOT_BYTES = 1024 * 1024;

/** Large sync messages may carry the whole file. Only optional presence can be dropped. */
function presenceFits(frame: Uint8Array, limit: number): boolean {
	if (frame.byteLength <= limit) return true;
	try {
		const message = new IncomingMessage(frame);
		message.readVarUint8Array(); // Skip the length-prefixed document address.
		return message.readVarUint() !== MessageType.Awareness;
	} catch {
		return false;
	}
}

const SOCKET_OPEN = 1;
const SOCKET_CLOSED = 3;
