import { Schema } from "effect";
import { uuidSchema } from "./uuid.ts";

/*
 * A board as each of its file versions keeps it: its artboards, back to
 * front, each with its name, its place and size on the board, and the
 * revision of the HTML it shows. The HTML itself is kept apart, one copy per
 * revision, so a version that changes one artboard shares the others' copies
 * with the version before it. Places and sizes are in a board's pixels: the
 * CSS pixels an artboard's page is laid out in, at 100% zoom.
 */

/** The least and most an artboard may be across or down, in a board's pixels. */
export const ARTBOARD_SIDE = { min: 40, max: 8000 } as const;

/** How many artboards one board may hold. */
export const MAX_ARTBOARDS = 500;

export const MAX_ARTBOARD_NAME_CHARACTERS = 200;

/** The room left between an artboard and the one placed beside it, in a board's pixels. */
export const ARTBOARD_GAP = 80;

/** An artboard's size when whoever adds it gives none: a desktop browser's window, in a board's pixels. */
export const DEFAULT_ARTBOARD_SIZE = { width: 1440, height: 900 } as const;

const artboardSide = Schema.Int.check(
	Schema.isBetween({ minimum: ARTBOARD_SIDE.min, maximum: ARTBOARD_SIDE.max }),
);

export const artboardNameSchema = Schema.Trim.check(
	Schema.isMinLength(1),
	Schema.isMaxLength(MAX_ARTBOARD_NAME_CHARACTERS),
	Schema.isPattern(/^[^\p{Cc}]*$/u),
);

/**
 * Names one copy of an artboard's HTML: the SHA-256 of its text, in
 * lowercase hex, as `file_read`'s revision names a file's content. A change
 * names the revision it was made on, and is refused once the artboard shows
 * another.
 */
export const artboardRevisionSchema = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/));

export const artboardModeSchema = Schema.Literals(["view", "edit"]);
export type ArtboardMode = typeof artboardModeSchema.Type;
export const artboardLayerSchema = Schema.Struct({
	id: Schema.Int,
	parent: Schema.NullOr(Schema.Int),
	tag: Schema.String,
	label: Schema.String,
	template: Schema.NullOr(Schema.Int),
	conditionalTemplate: Schema.NullOr(Schema.Int),
	textEditable: Schema.Boolean,
	styleEditable: Schema.Boolean,
});

export const artboardSchema = Schema.Struct({
	id: uuidSchema,
	name: artboardNameSchema,
	x: Schema.Int,
	y: Schema.Int,
	width: artboardSide,
	height: artboardSide,
	revision: artboardRevisionSchema,
});
export type Artboard = typeof artboardSchema.Type;

/** An artboard's place and size on its board, in a board's pixels. */
export type ArtboardPlace = Pick<Artboard, "x" | "y" | "width" | "height">;

export const boardSchema = Schema.Struct({
	/** Back to front: each is drawn over those before it. */
	artboards: Schema.Array(artboardSchema).check(
		Schema.isMaxLength(MAX_ARTBOARDS),
		Schema.makeFilter(
			(artboards: readonly Artboard[]) =>
				new Set(artboards.map(({ id }) => id)).size === artboards.length,
			{ message: "Each artboard needs an id of its own" },
		),
	),
});
export type Board = typeof boardSchema.Type;

/** A board as a file version keeps it, as JSON text. */
export const boardTextSchema = Schema.fromJsonString(boardSchema);
export const boardFromText = Schema.decodeUnknownSync(boardTextSchema);
export const textOfBoard = Schema.encodeSync(boardTextSchema);

/** A board with no artboards yet, as a new board's first version holds. */
export const EMPTY_BOARD: Board = { artboards: [] };

/**
 * Where an artboard of `size` goes when whoever adds it gives no place: at
 * the top of the board, `ARTBOARD_GAP` to the right of every artboard
 * already there, so it covers none of them.
 */
export function placeBesideArtboards(
	board: Board,
	size: Pick<ArtboardPlace, "width" | "height">,
): ArtboardPlace {
	const rightEdges = board.artboards.map(({ x, width }) => x + width + ARTBOARD_GAP);
	const top = Math.min(0, ...board.artboards.map(({ y }) => y));
	return { x: Math.max(0, ...rightEdges), y: top, ...size };
}
