export * as Boards from "./boards.ts";

import { MAX_FILE_CONTENT_CHARACTERS } from "@sugabots/contracts";
import {
	type Artboard,
	type Board,
	boardFromText,
	DEFAULT_ARTBOARD_SIZE,
	EMPTY_BOARD,
	MAX_ARTBOARDS,
	MAX_STICKY_NOTES,
	placeBesideArtboards,
	textOfBoard,
} from "@sugabots/contracts/boards";
import {
	ArtboardPatchRefused,
	BoardChangeRefused,
	FileContentTooLarge,
	FileEditTextUnmatched,
	FileStale,
} from "@sugabots/contracts/errors/files";
import type { FailureOf, InputOf, OutputOf } from "@sugabots/contracts/operations";
import { and, eq } from "drizzle-orm";
import { Context, Effect, Layer, Stream } from "effect";
import { BlobStore } from "../../blob-store/blob-store.ts";
import { type Database, query, serviceOperations } from "../../database/database.ts";
import { file } from "../../database/schema.ts";
import { Ids } from "../../ids/ids.ts";
import type { Approved } from "../../proofs/approved.ts";
import type { CanChangeFile } from "../../proofs/can-change-file.ts";
import type { CanEditFile } from "../../proofs/can-edit-file.ts";
import type { CanChangeChat } from "../../proofs/project-permissions.ts";
import type { ReachesFile } from "../../proofs/reaches-file.ts";
import { processLayer, Tier } from "../../tiers.ts";
import { createFileInChat, Files, reviseWrittenFile } from "../files.ts";
import { LiveDocuments } from "../live-documents/live-documents.ts";
import { contentRevision } from "../versions.ts";
import { artboardKey, readArtboardHtml } from "./artboard-html.ts";
import { applyArtboardPatch } from "./artboard-patch.ts";

/**
 * Member hand edits change the live revision. A bot change also
 * writes the board's next file version under the file's row lock. A change to
 * one artboard names the revision it was made on, and is refused once that
 * artboard shows another; changes to other artboards made meanwhile don't
 * conflict. A change that leaves the board as it was writes no version.
 */
export interface Interface {
	readonly useDesignSystem: MemberChange<"boards.useDesignSystem">;
	readonly editArtboard: MemberChange<"boards.editArtboard">;
	readonly restoreArtboardRevision: MemberChange<"boards.restoreArtboardRevision">;
	/** Creates an empty board in the bot's chat's project. */
	readonly create: <P, C, X>(
		chat: CanChangeChat<P, C>,
		approved: Approved<P, X, [C], "boards.create">,
	) => Effect.Effect<OutputOf<"boards.create">, FailureOf<"boards.create">>;
	/**
	 * Adds an artboard, beside the others unless given a place, or replaces
	 * one's HTML and any of its name, place and size. The outcome names the
	 * artboard and the revision it now shows.
	 */
	readonly write: Change<"boards.write">;
	/** Replaces the one passage of an artboard's HTML that matches `oldText`. */
	readonly edit: Change<"boards.edit">;
	/** Renames, moves, resizes, removes and reorders artboards, as of the board's latest file version. */
	readonly arrange: Change<"boards.arrange">;
	/** One artboard with its HTML, at the board's latest or a given file version. */
	readonly read: <P, F, X>(
		reach: ReachesFile<P, F>,
		approved: Approved<P, X, [F], "boards.read">,
	) => Effect.Effect<OutputOf<"boards.read">, FailureOf<"boards.read">>;
}

export class Service extends Context.Service<Service, Interface>()("@sugabots/core/Boards") {
	declare readonly [Tier]: "process";
}

export const make = Effect.gen(function* () {
	const blobs = yield* BlobStore.Service;
	const ids = yield* Ids.Service;
	const files = yield* Files.Service;
	const live = yield* LiveDocuments.Service;
	const operation = yield* serviceOperations<Interface>("Boards");

	/** Keeps `html` under its revision, unless the artboard already shows it. */
	const keepHtml = (fileId: string, revision: string, html: string, previousRevision?: string) =>
		Effect.gen(function* () {
			if (html.length > MAX_FILE_CONTENT_CHARACTERS)
				return yield* new FileContentTooLarge({ maxCharacters: MAX_FILE_CONTENT_CHARACTERS });
			if (revision === previousRevision) return;
			// An older version may hold this revision too, so its copy is never staged for
			// deletion or discarded when the write fails. One the write leaves behind goes
			// with the file's folder when the file is deleted.
			yield* blobs
				.put(artboardKey(fileId, revision), {
					contentType: "text/html; charset=utf-8",
					stream: Stream.succeed(new TextEncoder().encode(html)),
				})
				.pipe(Effect.orDie);
		});

	/**
	 * Applies a bot change to the live board, or the current version before its first
	 * live open. The receipt names the artboard it changed, if one.
	 */
	const change = <P, F, X, N extends ChangeName, E>(
		reach: CanChangeFile<P, F>,
		approved: Approved<P, X, [F], N>,
		apply: (
			board: Board,
			version: number,
			fileId: string,
		) => Effect.Effect<{ board: Board; artboard?: Artboard }, E, Database>,
	) =>
		reviseWrittenFile(blobs, ids, reach, approved, (row) =>
			Effect.gen(function* () {
				if (row.kind !== "board") return yield* notBoard();
				const changed = yield* live.changeBoard(reach, (board) =>
					apply(board, row.currentVersion, row.id),
				);
				if (!changed) return { status: "unchanged" as const, note: "The board is unchanged." };
				const artboard = changed.artboard && {
					id: changed.artboard.id,
					revision: changed.artboard.revision,
				};
				return { text: changed.text, title: row.title, titleFollowsContent: false, artboard };
			}),
		);

	return Service.of({
		useDesignSystem: (edit, { designSystemId }) =>
			operation(
				"useDesignSystem",
				live.editBoard(edit, (board) =>
					withDesignSystem(board, edit.reach.project.id, designSystemId),
				),
			),
		editArtboard: (edit, { artboardId, baseRevision, patch }) =>
			operation(
				"editArtboard",
				Effect.gen(function* () {
					const fileId = edit.reach.file.value;
					const base = yield* readArtboardHtml(blobs, fileId, baseRevision);
					const { html, nodeId } = yield* Effect.try({
						try: () => applyArtboardPatch(base, patch),
						catch: (error) => {
							if (error instanceof ArtboardPatchRefused) return error;
							throw error;
						},
					});
					const revision = contentRevision(html);
					yield* keepHtml(fileId, revision, html, baseRevision);
					yield* live.swapArtboardRevision(edit, artboardId, baseRevision, revision);
					return {
						revision,
						...(nodeId === null ? {} : { nodeId }),
						undo: { artboardId, before: baseRevision, after: revision },
					};
				}),
			),
		restoreArtboardRevision: (edit, { artboardId, from, to }) =>
			operation(
				"restoreArtboardRevision",
				Effect.gen(function* () {
					yield* readArtboardHtml(blobs, edit.reach.file.value, to);
					yield* live.swapArtboardRevision(edit, artboardId, from, to);
				}),
			),
		create: (chat, approved) =>
			operation(
				"create",
				createFileInChat(
					blobs,
					ids,
					chat,
					approved,
					withDesignSystem(EMPTY_BOARD, chat.reach.project.id, approved.input.designSystemId).pipe(
						Effect.map((board) => ({
							kind: "board" as const,
							title: approved.input.title,
							content: textOfBoard(board),
						})),
					),
				).pipe(Effect.catchTag("InvalidFileWrite", Effect.die)),
			),

		write: (reach, approved) =>
			operation(
				"write",
				change(reach, approved, (board, version, fileId) =>
					Effect.gen(function* () {
						const { fileId: _, html, artboardId, baseRevision, ...fields } = approved.input;
						const revision = contentRevision(html);
						if (artboardId !== undefined) {
							const previous = yield* artboardAt(board, artboardId, baseRevision, version);
							const artboard = { ...previous, ...fields, revision };
							yield* keepHtml(fileId, artboard.revision, html, previous.revision);
							return { board: withArtboard(board, artboard), artboard };
						}
						if (board.artboards.length >= MAX_ARTBOARDS)
							return yield* new BoardChangeRefused({ reason: "The board is full." });
						const artboard = {
							...placeBesideArtboards(board, DEFAULT_ARTBOARD_SIZE),
							...fields,
							name: approved.input.name,
							id: yield* ids.next,
							revision,
						};
						if (!Number.isSafeInteger(artboard.x))
							return yield* new BoardChangeRefused({
								reason:
									"There is no room beside the artboards. Give the new artboard an x position.",
							});
						yield* keepHtml(fileId, revision, html);
						return { board: withArtboard(board, artboard), artboard };
					}),
				),
			),

		edit: (reach, approved) =>
			operation(
				"edit",
				change(reach, approved, (board, version, fileId) =>
					Effect.gen(function* () {
						const { artboardId, baseRevision, oldText, newText } = approved.input;
						const previous = yield* artboardAt(board, artboardId, baseRevision, version);
						const parts = (yield* readArtboardHtml(blobs, fileId, previous.revision)).split(
							oldText,
						);
						if (parts.length !== 2)
							return yield* new FileEditTextUnmatched({ matches: parts.length - 1 });
						const html = parts.join(newText);
						const artboard = { ...previous, revision: contentRevision(html) };
						yield* keepHtml(fileId, artboard.revision, html, previous.revision);
						return { board: withArtboard(board, artboard), artboard };
					}),
				),
			),

		arrange: (reach, approved) =>
			operation(
				"arrange",
				change(reach, approved, (board, currentVersion) =>
					Effect.gen(function* () {
						if (currentVersion !== approved.input.baseVersion)
							return yield* new FileStale({ currentVersion });
						const updated = yield* arranged(board, approved.input);
						return {
							board: yield* withDesignSystem(
								updated,
								reach.reach.project.id,
								approved.input.designSystemId,
							),
						};
					}),
				),
			),

		read: (reach, approved) =>
			operation(
				"read",
				Effect.gen(function* () {
					const { version, artboardId } = approved.input;
					let board = version === undefined ? yield* live.boardForBots(reach) : undefined;
					if (!board) {
						const file = yield* version === undefined
							? files.get(reach)
							: files.getVersion(reach, version);
						if (file.kind !== "board") return yield* notBoard();
						board = boardFromText(file.content);
					}
					const artboard = yield* artboardIn(board, artboardId);
					return {
						...artboard,
						notes: board.notes.filter((note) => note.artboardId === artboardId),
						html: yield* readArtboardHtml(blobs, reach.file.value, artboard.revision),
					};
				}),
			),
	});
});

export const layerNoDeps = processLayer(Layer.effect(Service, make));

export const layer = layerNoDeps.pipe(Layer.provide([Files.layer, LiveDocuments.layer]));

type MemberChange<
	N extends "boards.useDesignSystem" | "boards.editArtboard" | "boards.restoreArtboardRevision",
> = <P, F>(
	edit: CanEditFile<P, F>,
	input: Omit<InputOf<N>, "fileId">,
) => Effect.Effect<OutputOf<N>, FailureOf<N>>;

type ChangeName = "boards.write" | "boards.edit" | "boards.arrange";

export type Change<N extends ChangeName> = <P, F, X>(
	reach: CanChangeFile<P, F>,
	approved: Approved<P, X, [F], N>,
) => Effect.Effect<OutputOf<N>, FailureOf<N>>;

const notBoard = () => new BoardChangeRefused({ reason: "This file is not a board." });

const noSuchArtboard = () => new BoardChangeRefused({ reason: "The board has no such artboard." });

const artboardIn = (board: Board, id: string) =>
	Effect.fromNullishOr(board.artboards.find((artboard) => artboard.id === id)).pipe(
		Effect.mapError(noSuchArtboard),
	);

/** The artboard `id`, refused as stale unless it still shows `revision`. */
const artboardAt = (board: Board, id: string, revision: string, currentVersion: number) =>
	artboardIn(board, id).pipe(
		Effect.filterOrFail(
			(artboard) => artboard.revision === revision,
			() => new FileStale({ currentVersion }),
		),
	);

/** `board` with `artboard` in place of the one with its id, or added in front of the rest. */
function withArtboard(board: Board, artboard: Artboard): Board {
	const replacing = board.artboards.some(({ id }) => id === artboard.id);
	return {
		...board,
		artboards: replacing
			? board.artboards.map((current) => (current.id === artboard.id ? artboard : current))
			: [...board.artboards, artboard],
	};
}

const arranged = (
	board: Board,
	{
		changes = [],
		remove = [],
		order,
		addNotes = [],
		editNotes = [],
		removeNotes = [],
	}: InputOf<"boards.arrange">,
) =>
	Effect.gen(function* () {
		const remaining = new Map(board.artboards.map((artboard) => [artboard.id, artboard]));
		const touched = [...remove, ...changes.map(({ artboardId }) => artboardId)];
		if (new Set(touched).size !== touched.length)
			return yield* new BoardChangeRefused({ reason: "Change or remove each artboard only once." });
		for (const id of remove) if (!remaining.delete(id)) return yield* noSuchArtboard();
		for (const { artboardId, ...fields } of changes) {
			const previous = remaining.get(artboardId);
			if (!previous) return yield* noSuchArtboard();
			remaining.set(artboardId, { ...previous, ...fields });
		}
		const byId = new Map(board.notes.map((note) => [note.id, note]));
		const touchedNotes = [
			...removeNotes,
			...editNotes.map((n) => n.id),
			...addNotes.map((n) => n.id),
		];
		if (new Set(touchedNotes).size !== touchedNotes.length)
			return yield* new BoardChangeRefused({
				reason: "Change or remove each sticky note only once.",
			});
		for (const id of removeNotes) if (!byId.delete(id)) return yield* missingNote();
		for (const note of editNotes) {
			const current = byId.get(note.id);
			if (!current) return yield* missingNote();
			byId.set(note.id, { ...current, ...note });
		}
		for (const note of addNotes) {
			if (byId.has(note.id))
				return yield* new BoardChangeRefused({ reason: "The sticky note id is already in use." });
			byId.set(note.id, note);
		}
		if (byId.size > MAX_STICKY_NOTES)
			return yield* new BoardChangeRefused({ reason: "The board is full of sticky notes." });
		const notes = [...byId.values()];
		if (!order) return { ...board, notes, artboards: [...remaining.values()] };
		const artboards: Artboard[] = [];
		for (const id of order) {
			const artboard = remaining.get(id);
			if (!artboard) return yield* invalidOrder();
			artboards.push(artboard);
			remaining.delete(id);
		}
		if (remaining.size) return yield* invalidOrder();
		return { ...board, notes, artboards };
	});

function withDesignSystem(board: Board, projectId: string, id: string | null | undefined) {
	return Effect.gen(function* () {
		if (id === undefined) return board;
		const { designSystem: _, ...rest } = board;
		if (id === null) return rest;
		const [designSystem] = yield* query((db) =>
			db
				.select({ fileId: file.id, version: file.currentVersion })
				.from(file)
				.where(and(eq(file.id, id), eq(file.projectId, projectId), eq(file.kind, "design-system"))),
		);
		if (!designSystem)
			return yield* new BoardChangeRefused({ reason: "Choose a design system in this project." });
		return { ...rest, designSystem };
	});
}

const missingNote = () => new BoardChangeRefused({ reason: "The board has no such sticky note." });

const invalidOrder = () =>
	new BoardChangeRefused({ reason: "Name each remaining artboard once in the order." });
