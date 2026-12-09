import { Effect, Schema } from "effect";
import { declarationsSchema } from "./artboard-properties.ts";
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
	properties: Schema.optionalKey(declarationsSchema),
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

export const MAX_STICKY_NOTES = 500;
export const MAX_STICKY_NOTE_CHARACTERS = 2000;
export const STICKY_NOTE_COLORS = ["yellow", "pink", "blue", "green"] as const;
export const STICKY_NOTE_WIDTH = { min: 100, max: 800 } as const;
export const stickyNoteSchema = Schema.Struct({
	id: uuidSchema,
	x: Schema.Int,
	y: Schema.Int,
	width: Schema.Int.check(
		Schema.isBetween({ minimum: STICKY_NOTE_WIDTH.min, maximum: STICKY_NOTE_WIDTH.max }),
	),
	text: Schema.String.check(Schema.isMaxLength(MAX_STICKY_NOTE_CHARACTERS)),
	color: Schema.Literals(STICKY_NOTE_COLORS),
	artboardId: Schema.optionalKey(uuidSchema),
});
export type StickyNote = typeof stickyNoteSchema.Type;

export const boardDesignSystemSchema = Schema.Struct({
	fileId: uuidSchema,
	version: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 2147483647 })),
});
export type BoardDesignSystem = typeof boardDesignSystemSchema.Type;

export const boardSchema = Schema.Struct({
	designSystem: Schema.optionalKey(boardDesignSystemSchema),
	notes: Schema.Array(stickyNoteSchema)
		.check(
			Schema.isMaxLength(MAX_STICKY_NOTES),
			Schema.makeFilter((notes) => new Set(notes.map((note) => note.id)).size === notes.length, {
				message: "Each sticky note needs an id of its own",
			}),
		)
		.pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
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

export const ARTBOARD_OPEN_MESSAGE = "artboard:open";
export const ARTBOARD_ESCAPE_MESSAGE = "artboard:escape";

/**
 * Lets a played artboard follow its links to other artboards: inside the
 * app, by asking its host to open the artboard identified by id or name (or to close playback,
 * on Escape); opened on its own, as from an exported board, by opening that
 * artboard's file from `artboardFiles`, artboard id or name to relative path.
 */
export const artboardLinkRuntime = (artboardFiles: ReadonlyMap<string, string> = new Map()) => `
(() => {
const artboardFiles = new Map(${JSON.stringify([...artboardFiles]).replaceAll("<", "\\u003c")});
document.addEventListener("click", (event) => {
	if (event.defaultPrevented || event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
	if (!(event.target instanceof Element)) return;
	const prefix = "#artboard=";
	const link = event.target.closest('a[href^="' + prefix + '"], [data-artboard-link]');
	if (!link) return;
	let name = link.getAttribute("data-artboard-link");
	if (name === null) {
		try { name = decodeURIComponent(link.getAttribute("href").slice(prefix.length)); }
		catch { return; }
	}
	if (!name) return;
	if (window.parent === window) {
		const file = artboardFiles.get(name);
		if (!file) return;
		event.preventDefault();
		window.location.assign(file);
		return;
	}
	event.preventDefault();
	parent.postMessage({ type: "${ARTBOARD_OPEN_MESSAGE}", name }, "*");
});
document.addEventListener("keydown", (event) => {
	if (event.key === "Escape" && !event.defaultPrevented && window.parent !== window)
		parent.postMessage({ type: "${ARTBOARD_ESCAPE_MESSAGE}" }, "*");
});
})();`;

/** A board as a file version keeps it, as JSON text. */
export const boardTextSchema = Schema.fromJsonString(boardSchema);
export const boardFromText = Schema.decodeUnknownSync(boardTextSchema);
export const textOfBoard = Schema.encodeSync(boardTextSchema);

/** A board with no artboards yet, as a new board's first version holds. */
export const EMPTY_BOARD: Board = { artboards: [], notes: [] };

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
