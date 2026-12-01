export * as LiveDocuments from "./live-documents.ts";

import { type Document, Hocuspocus } from "@hocuspocus/server";
import {
	type BotColor,
	type BotEyes,
	type BotShape,
	LIVE_FILE_KINDS,
	type LiveEditorBuiltFor,
	type LiveFileKind,
	MAX_FILE_CONTENT_CHARACTERS,
} from "@sugabots/contracts";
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
	type EditRequest,
	editRequestIn,
	encodeFileNameChanged,
	LIVE_DOCUMENT_CONTENT,
	LIVE_DOCUMENT_EDIT_REQUESTS,
	LIVE_DOCUMENT_PARTICIPANT,
	LIVE_DOCUMENT_SCHEMA,
	type LiveDocumentParticipant,
	suggestionId,
	suggestionsAsAttributes,
	suggestionsFromAttributes,
	writeEditRequest,
} from "@sugabots/contracts/live-document";
import {
	fileNameFromHeading,
	liveDocumentFromText,
	liveDocumentSchema,
} from "@sugabots/contracts/live-document-text";
import type { Node } from "@tiptap/pm/model";
import {
	prosemirrorToYXmlFragment,
	updateYFragment,
	yXmlFragmentToProseMirrorRootNode,
} from "@tiptap/y-tiptap";
import { and, eq } from "drizzle-orm";
import { Context, Effect, Layer, Stream } from "effect";
import {
	applyUpdate,
	Doc,
	encodeStateAsUpdate,
	mergeUpdates,
	XmlElement,
	type XmlFragment,
	XmlText,
} from "yjs";
import { BlobStore } from "../../blob-store/blob-store.ts";
import type { ChatEvent } from "../../chats/events.ts";
import { editRequestsAnsweredBy, editRequestsForTrigger } from "../../chats/turns/turns.ts";
import {
	afterCommit,
	type Database,
	query,
	serviceOperations,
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
import { contentRevision, versionContent } from "../versions.ts";
import { readHtml } from "./html-reader.ts";
import {
	changedTo,
	type Refused,
	textWithoutSuggestions,
	withoutSuggestions,
} from "./suggestions.ts";

/**
 * A file members edit live while it is being edited: its live document, one
 * copy held in this process that every editor changes at once. Members
 * reach it over a socket from the editor, and a bot's file tools change it
 * here, so neither waits for the other and both see each other's work as it
 * lands. One process holds one of these, so every editor of a file changes
 * the same copy.
 *
 * What the copy holds, and how it is read and written as text, is the
 * file's kind's: a document's markdown, or a deck's HTML. Every method reads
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
	 * (`undefined`), and with `DeckHtmlUnreadable` when it starts from a
	 * deck's HTML that can't be read whole.
	 */
	readonly join: <P, F>(
		reach: ReachesFile<P, F>,
		builtFor: LiveEditorBuiltFor | undefined,
		outgoing: Outgoing,
	) => Effect.Effect<
		Participant,
		ActionForbidden | ResourceHidden | LiveEditorRefused | DeckHtmlUnreadable
	>;
	/**
	 * The file's live document as a bot reads it: as its text, a document's
	 * markdown or a deck's HTML, without the suggestions pending in it.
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
	 * with `ResourceHidden` for a file of a kind members don't edit live, with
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
	 * change with undefined content changes nothing. `undefined` if the file
	 * has no live document, as for `textForBots`.
	 *
	 * A change made in the turn answering an edit request for this file, as the message the turn was asked with or one of its steers,
	 * waits there as one suggestion, words and how a deck looks alike, which
	 * members accept or undo. Any other change is made.
	 *
	 * Refused, changing nothing: with `SuggestionBlocked` for a suggestion of
	 * what can't carry one, `DeckHtmlRefused` for a deck's HTML that says
	 * nothing or can't be read whole, `LiveDocumentUnreadable` when the
	 * document holds what this version can't read, which a change would
	 * lose, and `FileContentTooLarge` for a change that would take its text
	 * past the most a file holds.
	 */
	readonly rewrite: <P, F, X, E>(
		canChange: CanChangeFile<P, F>,
		approved: Approved<P, X, [F], "files.write" | "files.edit">,
		change: (text: string) => Effect.Effect<PreparedRewrite<E>, E>,
		renaming: boolean,
	) => Effect.Effect<
		Rewritten | undefined,
		| E
		| FileStale
		| SuggestionBlocked
		| DeckHtmlRefused
		| LiveDocumentUnreadable
		| FileContentTooLarge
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

	/** Read through live blobs written before live state shared the file transaction. */
	const legacyState = (fileId: string) =>
		blobs.get(stateKey(fileId)).pipe(
			Effect.flatMap((blob) => Stream.runCollect(blob.stream)),
			Effect.map((chunks) => Buffer.concat(chunks)),
			Effect.catchTag("BlobNotFound", () => Effect.undefined),
			// A store that can't be reached is an infrastructure fault, as it is for a file's versions.
			Effect.orDie,
		);

	const loaded = new Map<string, Document>();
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
					name: file.name,
					projectId: file.projectId,
					nameFromHeading: file.nameFromHeading,
					kind: file.kind,
				})
				.from(file)
				.where(eq(file.id, id))
				.for("update"),
		);
	const stored = (id: string) =>
		Effect.gen(function* () {
			const [row] = yield* query((db) =>
				db
					.select({ state: fileLiveState.state })
					.from(fileLiveState)
					.where(eq(fileLiveState.fileId, id)),
			);
			return row?.state ?? (yield* legacyState(id));
		});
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
	const save = (id: string, bytes: Uint8Array) => {
		const state = Buffer.from(bytes);
		return query((db) =>
			db
				.insert(fileLiveState)
				.values({ fileId: id, state })
				.onConflictDoUpdate({ target: fileLiveState.fileId, set: { state } }),
		).pipe(Effect.asVoid);
	};
	const saveEditor = (id: string, document: Doc) =>
		transaction(
			Effect.gen(function* () {
				const [row] = yield* lockFile(id);
				if (!row) {
					unsaved.delete(id);
					return;
				}
				const copy = yield* snapshot(id);
				if (!copy) return;
				applyUpdate(copy, encodeStateAsUpdate(document));
				if (row.projectId && (yield* removeDeletedRequests(id, copy))) {
					yield* publish(id, copy);
				} else {
					yield* save(id, encodeStateAsUpdate(copy));
				}
				if (row.nameFromHeading && (row.kind === "markdown" || row.kind === "slides")) {
					const reading = read(copy, row.kind);
					if (reading.outcome === "whole") {
						const name = fileNameFromHeading(withoutSuggestions(reading.content));
						if (name !== row.name) {
							yield* query((db) => db.update(file).set({ name }).where(eq(file.id, id)));
							yield* notifyNameChanged(id, name);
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
					onStoreDocument: ({ documentName, document }) =>
						runPromise(saveEditor(documentName, document)),
				}),
		),
		(instance) =>
			Effect.gen(function* () {
				const loaded = [...instance.documents.values()];
				instance.closeConnections();
				// The sync layer starts its pending stores without waiting for them, so
				// every document still in memory is stored here too, and waited for.
				instance.flushPendingStores();
				yield* Effect.forEach(loaded, (document) => saveEditor(document.name, document), {
					discard: true,
				});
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
			if (!row || !isLiveKind(row.kind)) return undefined;
			return { id: row.id, kind: row.kind };
		});

	/** `liveFile`, or `ResourceHidden` when the file isn't one members edit live. */
	const requireLiveFile = (fileId: string) =>
		liveFile(fileId).pipe(
			Effect.filterOrFail(
				(found) => found !== undefined,
				() => new ResourceHidden({ resource: "file" }),
			),
		);

	/** The file's last version, as the live document it opens as. */
	const lastVersionOpened = ({ id, kind }: LiveFile) =>
		Effect.gen(function* () {
			const [version] = yield* query((db) =>
				db
					.select({ id: fileVersion.id })
					.from(fileVersion)
					.innerJoin(file, eq(file.id, fileVersion.fileId))
					.where(and(eq(fileVersion.fileId, id), eq(fileVersion.number, file.currentVersion))),
			);
			if (!version) return yield* Effect.die(new Error(`File ${id} has no current version`));
			return yield* opened(kind, yield* versionContent(blobs, id, version.id));
		});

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

	return Service.of({
		notifyNameChanged,
		showEditRequest: (edit, messageId, botId, instruction) =>
			operation(
				"showEditRequest",
				transaction(
					Effect.gen(function* () {
						const found = yield* requireLiveFile(edit.reach.file.value);
						if (!(yield* lockFile(found.id)).length)
							return yield* new ResourceHidden({ resource: "file" });
						let document = yield* snapshot(found.id);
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
						yield* publish(found.id, document);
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
							if (!(yield* lockFile(fileId)).length) continue;
							const document = yield* snapshot(fileId);
							if (document && markAnswered(document, [messageId])) yield* publish(fileId, document);
						}
					}
				}),
			),

		join: (reach, builtFor, outgoing) =>
			operation(
				"join",
				Effect.gen(function* () {
					yield* proveIsMember(reach.principal);
					const found = yield* requireLiveFile(reach.file.value);
					// The sync layer deletes, for everyone, whatever an editor's schema can't hold.
					if (builtFor?.schema !== LIVE_DOCUMENT_SCHEMA || builtFor.kind !== found.kind) {
						return yield* new LiveEditorRefused();
					}
					yield* transaction(
						Effect.gen(function* () {
							const [row] = yield* lockFile(found.id);
							if (!row) return yield* new ResourceHidden({ resource: "file" });
							// A project file survives deletion of the chat that held its edit request.
							if (row.projectId) {
								const copy = yield* snapshot(found.id);
								if (copy) {
									if (yield* removeDeletedRequests(found.id, copy)) yield* publish(found.id, copy);
									return;
								}
							} else if (yield* stored(found.id)) return;
							const seed = new Doc();
							prosemirrorToYXmlFragment(yield* lastVersionOpened(found), fragmentOf(seed));
							yield* save(found.id, encodeStateAsUpdate(seed));
						}),
					);
					let open = true;
					const client = hocuspocus.handleConnection(
						{
							send: (data) => {
								if (!(data instanceof Uint8Array))
									throw new Error("Live documents send bytes only");
								outgoing.send(data);
							},
							close: () => {
								open = false;
								outgoing.close();
							},
							get readyState() {
								return open ? SOCKET_OPEN : SOCKET_CLOSED;
							},
						},
						new Request(`http://live.invalid/${found.id}`),
						{ fileId: found.id, readOnly: !mayEditFile(reach) },
					);
					return {
						receive: (bytes: Uint8Array) => {
							if (open) client.handleMessage(bytes);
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
					const found = yield* requireLiveFile(reach.file.value);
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

		rewrite: (canChange, approved, change, renaming) =>
			operation(
				"rewrite",
				Effect.gen(function* () {
					const found = yield* liveFile(canChange.reach.file.value);
					if (!found) return undefined;
					const document = yield* snapshot(found.id);
					if (!document) return undefined;
					const author = yield* authorOf(approved.principal.value, found.id);
					const unique = yield* ids.next;
					const revision =
						"baseRevision" in approved.input ? approved.input.baseRevision : undefined;
					const live = read(document, found.kind);
					if (live.outcome === "notADeck") return yield* refusalFor("notADeck");
					const text = textWithoutSuggestions(live.content);
					if (revision !== undefined && contentRevision(text) !== revision)
						return yield* new FileStale({ currentVersion: approved.input.baseVersion ?? 1 });
					const prepared = yield* change(text);
					if (prepared.content === undefined) return { outcome: "unchanged" as const, text };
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
					if (rewriting.outcome !== "unchanged") {
						yield* prepared.keepImages;
						yield* publish(found.id, document, author);
						yield* Effect.forkIn(hideBotLater(found.id), layerScope);
					}
					return rewriting;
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
	readonly content: string | undefined;
	readonly keepImages: Effect.Effect<void, E>;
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
}

interface LiveFile {
	readonly id: string;
	readonly kind: LiveFileKind;
}

const LIVE_KINDS: ReadonlySet<string> = new Set(LIVE_FILE_KINDS);

const isLiveKind = (kind: string): kind is LiveFileKind => LIVE_KINDS.has(kind);

/**
 * `text`, a file's last version, as the live document it opens as (see
 * `liveDocumentFromText`): fails with `DeckHtmlUnreadable` for a deck's HTML
 * that can't be read whole.
 */
const opened = (kind: LiveFileKind, text: string): Effect.Effect<Node, DeckHtmlUnreadable> =>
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
	kind: LiveFileKind,
	author: Author,
	unique: string,
	live: Node,
	text: string,
	wanted: string,
	renaming: boolean,
): Rewritten | { readonly refused: Refusal } {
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
	FileStale | SuggestionBlocked | DeckHtmlRefused | LiveDocumentUnreadable | FileContentTooLarge
> {
	switch (refused) {
		case "pendingMove":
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
function read(document: Doc, kind: LiveFileKind): LiveContent {
	const copy = new Doc();
	applyUpdate(copy, encodeStateAsUpdate(document));
	const shared = copy.getXmlFragment(LIVE_DOCUMENT_CONTENT);
	const before = sizeOf(shared);
	const content = suggestionsFromAttributes(
		yXmlFragmentToProseMirrorRootNode(shared, liveDocumentSchema(kind)),
	);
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

/** Under the file's folder, `files/<fileId>`, which the `file_blob_deletion` trigger queues for deletion with the file. */
const stateKey = (fileId: string) => BlobStore.key("files", fileId, "live");

/** The caret colour bots are shown with. */
const BOT_CARET_COLOR = "#0d9488";

/** How long members see a bot's name in the document after it writes. */
const BOT_SHOWN_FOR = "6 seconds";

const SOCKET_OPEN = 1;
const SOCKET_CLOSED = 3;
