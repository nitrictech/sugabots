import {
	isSuggestChangesEnabled,
	revertSuggestions,
} from "@handlewithcare/prosemirror-suggest-changes";
import {
	holdsSuggestion,
	SUGGESTED_DELETION,
	SUGGESTED_INSERTION,
} from "@sugabots/contracts/live-document";
import {
	bodyOf,
	boxAttributesOf,
	FIRST_BOX_IN_SLIDE,
	isSkipped,
	laidOutAnew,
	layoutOf,
	newBox,
	newSlide,
	newTable,
	resetToTemplate,
	SLIDE,
	SLIDE_BODY,
	SLIDE_BOX,
	SPEAKER_NOTES,
	setBoxAttributes,
} from "@sugabots/contracts/live-slides";
import type { BoxAttributes, BoxRole } from "@sugabots/contracts/slide-box";
import {
	type Frame,
	SLIDE_HEIGHT,
	SLIDE_UNIT,
	SLIDE_WIDTH,
} from "@sugabots/contracts/slide-geometry";
import type { SlideLayout } from "@sugabots/contracts/slide-layouts";
import { findParentNodeClosestToPos } from "@tiptap/core";
import type { Node } from "@tiptap/pm/model";
import {
	EditorState,
	NodeSelection,
	Selection,
	TextSelection,
	type Transaction,
} from "@tiptap/pm/state";
import { cellAround } from "@tiptap/pm/tables";
import { sameFrame } from "./box-frames.ts";
import { type FollowedNode, whereFollowedNodeIs } from "./followed-node.ts";
import { nodeOf } from "./schema-nodes.ts";
import { asOneSuggestion, madeAsItIs } from "./suggesting.ts";
import { suggestedAttributesOf } from "./suggestions.ts";

/*
 * A `slides` deck being edited: its slides, and the changes made to them
 * whole, from the strip of slides and the stage. Each change is one
 * transaction. Suggesting mode turns a change to what a deck says into one
 * suggestion; a change to where its boxes sit, or adding or deleting a box,
 * is made at once, for everybody, never as a suggestion (`madeAsItIs`).
 *
 * A slide is known by where it starts in the deck (`SlidePos`) or by its
 * place among the slides (`SlideIndex`), and a box by its place among its
 * slide's boxes (`BoxIndex`) or by where it starts (`BoxPos`): each a number
 * of its own type, so one given where another is asked for doesn't compile.
 */

declare const slidePosBrand: unique symbol;
declare const slideIndexBrand: unique symbol;
declare const boxIndexBrand: unique symbol;
declare const boxPosBrand: unique symbol;

/** Where a slide starts in its deck's document. */
export type SlidePos = number & { readonly [slidePosBrand]: true };

/** A slide's place among its deck's slides, from 0. */
export type SlideIndex = number & { readonly [slideIndexBrand]: true };

/** A box's place among the boxes of its slide's body, from 0. */
export type BoxIndex = number & { readonly [boxIndexBrand]: true };

/** Where a box starts in its deck's document. */
export type BoxPos = number & { readonly [boxPosBrand]: true };

/** What each layout is called, in the layout picker and in a suggestion's card. */
export const LAYOUT_NAMES: Record<SlideLayout, string> = {
	title: "Title",
	bullets: "Title and bullets",
	columns: "Two columns",
	image: "Image and text",
	section: "Section break",
	quote: "Quote",
	table: "Table",
	blank: "Blank",
};

/** A slide of a deck: the node, where it starts, and its place among the slides. */
export interface SlideAt {
	node: Node;
	pos: SlidePos;
	index: SlideIndex;
}

export function slidesOf(deck: Node): SlideAt[] {
	const slides: SlideAt[] = [];
	deck.forEach((node, pos, index) => {
		slides.push({ node, pos: pos as SlidePos, index: index as SlideIndex });
	});
	return slides;
}

/** The index of the slide holding `pos`, or of the slide after it when it falls between two. */
export function slideIndexAt(deck: Node, pos: number): SlideIndex {
	return Math.min(deck.resolve(pos).index(0), deck.childCount - 1) as SlideIndex;
}

/**
 * `index`, a slide's place as a list of `deck`'s slides numbers it from 0, as
 * that slide's index: `undefined` when `deck` has no slide there.
 */
export const slideIndexIn = (deck: Node, index: number): SlideIndex | undefined =>
	Number.isInteger(index) && index >= 0 && index < deck.childCount
		? (index as SlideIndex)
		: undefined;

/**
 * Where the slide `followed` (see `followNode`) starts in `deck`, or
 * `undefined` once it is gone, or when what `followed` follows is no slide.
 */
export function whereFollowedSlideIs(deck: Node, followed: FollowedNode): SlidePos | undefined {
	const pos = whereFollowedNodeIs(deck, followed);
	if (pos === undefined || deck.nodeAt(pos)?.type.name !== SLIDE) return undefined;
	return pos as SlidePos;
}

/**
 * Where the box `followed` (see `followNode`) starts in `deck`, or
 * `undefined` once it is gone, or when what `followed` follows is no box.
 */
export function whereFollowedBoxIs(deck: Node, followed: FollowedNode): BoxPos | undefined {
	const pos = whereFollowedNodeIs(deck, followed);
	if (pos === undefined || deck.nodeAt(pos)?.type.name !== SLIDE_BOX) return undefined;
	return pos as BoxPos;
}

/**
 * Where the box `followed` (see `followNode`) is in `deck`: where it starts,
 * where its slide starts, and its place among that slide's boxes.
 * `undefined` once it is gone.
 */
export function placeOfFollowedBox(
	deck: Node,
	followed: FollowedNode,
): { boxPos: BoxPos; slidePos: SlidePos; box: BoxIndex } | undefined {
	const boxPos = whereFollowedBoxIs(deck, followed);
	if (boxPos === undefined) return undefined;
	// A deck holds slides, which hold their body, which holds the boxes.
	const place = deck.resolve(boxPos);
	return { boxPos, slidePos: place.before(1) as SlidePos, box: place.index(2) as BoxIndex };
}

/** The index of the box on the slide at `slideIndex` that holds `pos`, if one does. */
export function boxHolding(deck: Node, pos: number, slideIndex: SlideIndex): BoxIndex | undefined {
	const place = deck.resolve(pos);
	// A deck holds slides, which hold their body, which holds the boxes.
	if (place.depth < 3 || place.index(0) !== slideIndex) return undefined;
	return place.node(2).type.name === SLIDE_BODY ? (place.index(2) as BoxIndex) : undefined;
}

/** `index`, a place among `slide`'s boxes, as that box's index: `undefined` when its body holds no box there. */
export const boxIndexIn = (slide: Node, index: number): BoxIndex | undefined =>
	Number.isInteger(index) && index >= 0 && index < bodyOf(slide).childCount
		? (index as BoxIndex)
		: undefined;

/** One of the boxes a slide's body holds, as the stage and a drawing of the slide treat it. */
export interface BoxOfSlide {
	node: Node;
	index: BoxIndex;
	/** Where it starts, counted from where its slide starts. */
	startInSlide: number;
	/** How it is drawn: where, what it is for, and how it is painted. */
	attributes: BoxAttributes;
}

/** The boxes `slide`'s body holds, in the order they are drawn, each over those before it. */
export function boxesOf(slide: Node): BoxOfSlide[] {
	const boxes: BoxOfSlide[] = [];
	bodyOf(slide).forEach((node, offset, index) => {
		boxes.push({
			node,
			index: index as BoxIndex,
			startInSlide: FIRST_BOX_IN_SLIDE + offset,
			attributes: boxAttributesOf(node),
		});
	});
	return boxes;
}

/** Where `slide`'s notes start, counted from where the slide starts: past its own start and its body. */
export const notesStartInSlide = (slide: Node): number => 1 + bodyOf(slide).nodeSize;

/** Whether somebody proposes adding the slide, or removing it. */
export function proposedChangeOf(slide: Node): "adding" | "removing" | undefined {
	if (slide.marks.some((mark) => mark.type.name === SUGGESTED_INSERTION)) return "adding";
	if (slide.marks.some((mark) => mark.type.name === SUGGESTED_DELETION)) return "removing";
	return undefined;
}

/** Where the first box of the slide starting at `slidePos` starts. */
const firstBoxPos = (slidePos: number) => slidePos + FIRST_BOX_IN_SLIDE;

/** Adds a new slide of `layout` after the slide at `after`, with the caret at its start. */
export function addSlide(state: EditorState, after: SlideIndex, layout: SlideLayout): Transaction {
	const previous = slidesOf(state.doc)[after];
	const at = previous ? previous.pos + previous.node.nodeSize : state.doc.content.size;
	const adding = state.tr.insert(at, newSlide(state.schema, layout));
	return adding
		.setSelection(TextSelection.near(adding.doc.resolve(firstBoxPos(at))))
		.scrollIntoView();
}

/**
 * Puts the caret at the start of the slide at `index`: in its first box, or
 * in its notes when it has no box.
 */
export function selectSlide(state: EditorState, index: SlideIndex): Transaction | undefined {
	const slide = slidesOf(state.doc)[index];
	if (!slide) return undefined;
	return state.tr.setSelection(TextSelection.near(state.doc.resolve(firstBoxPos(slide.pos))));
}

/**
 * Selects all the text of the box the selection is in, or of the slide's
 * notes when it is in them: a text selection from the first place text can go
 * there to the last, or to the end of the last line with something on it
 * where a table would cut the selection short otherwise (`endKeptByTables`). A
 * box selected whole has its text selected. `undefined` anywhere else, such
 * as across two boxes, and in a box with nowhere text can go.
 */
export function selectAllOfBoxOrNotes(state: EditorState): Transaction | undefined {
	const range = boxOrNotesContentRange(state.selection);
	if (!range) return undefined;
	const { doc } = state;
	const first = Selection.findFrom(doc.resolve(range.start), 1, true);
	const last = Selection.findFrom(doc.resolve(range.end), -1, true);
	// With nowhere text can go in the range, the search forward goes on past its end,
	// and the search back before its start.
	if (!first || !last || first.from > range.end || last.to < range.start) return undefined;
	const end = endKeptByTables(doc, first.from, last.to);
	return state.tr.setSelection(TextSelection.create(doc, first.from, end));
}

/**
 * Where a text selection from `from` to `to`, the end of a line, can end and
 * be kept whole. The editing of tables (prosemirror-tables) cuts a text
 * selection back to the line it starts on when its ends are in different
 * cells of a table, or only one is in a cell, and it ends on an empty line.
 * Such a selection ends instead at the end of the last line in it with
 * something on it, or at `from` when none has; any other ends at `to`.
 */
function endKeptByTables(doc: Node, from: number, to: number): number {
	const $from = doc.resolve(from);
	const $to = doc.resolve(to);
	if (cellAround($from)?.pos === cellAround($to)?.pos || $to.parentOffset > 0) return to;
	let end = from;
	doc.nodesBetween(from, to, (node, pos) => {
		if (!node.isTextblock) return true;
		if (node.content.size > 0) end = pos + node.nodeSize - 1;
		return false;
	});
	return end;
}

/** Where what's inside the box or notes holding all of `selection` starts and ends, if a box or notes does. */
function boxOrNotesContentRange(selection: Selection): { start: number; end: number } | undefined {
	if (selection instanceof NodeSelection && selection.node.type.name === SLIDE_BOX) {
		return { start: selection.from + 1, end: selection.to - 1 };
	}
	const holder = findParentNodeClosestToPos(selection.$from, (node) =>
		[SLIDE_BOX, SPEAKER_NOTES].includes(node.type.name),
	);
	if (!holder) return undefined;
	const end = holder.start + holder.node.content.size;
	return selection.to <= end ? { start: holder.start, end } : undefined;
}

/**
 * Lays the slide at `index` out by `layout`, as a bot's change of its layout
 * lays it out too (`laidOutAnew`): its boxes of the roles the new layout
 * places go where its template places them, what they hold moved by what each
 * is for, losing nothing, and every box it places but the slide lacks added.
 * A box that holds what it held keeps its node, and is only drawn anew, so
 * somebody typing in it keeps what they type. `undefined` when the slide has
 * that layout already, or when a suggestion waits in it (see
 * `holdsSuggestion`): a suggestion in a box that changes would be lost.
 */
export function changeLayout(
	state: EditorState,
	index: SlideIndex,
	layout: SlideLayout,
): Transaction | undefined {
	const slide = slidesOf(state.doc)[index];
	if (!slide || layoutOf(slide.node) === layout || holdsSuggestion(slide.node)) return undefined;
	const laidOut = laidOutAnew(slide.node, layout);
	// The attribute first, as the API's change does: setting it moves nothing still to be replaced.
	const changing = state.tr.setNodeAttribute(slide.pos, "layout", layout);
	return asOneSuggestion(rearrangeBoxes(changing, slide.pos, bodyOf(laidOut).children));
}

/**
 * Whether resetting `slide`'s layout (`resetLayout`) would change anything:
 * whether its boxes of the roles its layout places have moved from where its
 * template places them, or are drawn otherwise, and none of what it would
 * change of them waits on a suggestion.
 */
export const canResetLayout = (slide: Node): boolean => slideReset(slide) !== undefined;

/**
 * Puts each box of the slide at `index` of a role its layout places back
 * where its template places it (`resetToTemplate`), every other box, and what
 * each holds, as it is. Where a box sits is never a suggestion, so it is made
 * at once, even while the member is suggesting. `undefined` when resetting
 * would change nothing (`canResetLayout`).
 */
export function resetLayout(state: EditorState, index: SlideIndex): Transaction | undefined {
	const slide = slidesOf(state.doc)[index];
	const reset = slide && slideReset(slide.node);
	if (!slide || !reset) return undefined;
	return madeAsItIs(rearrangeBoxes(state.tr, slide.pos, bodyOf(reset).children));
}

/**
 * `slide` with its layout reset (`resetToTemplate`): `undefined` when that
 * changes nothing, or would change an attribute of one of its boxes that a
 * suggestion waits to change, which rejecting it would put back.
 */
function slideReset(slide: Node): Node | undefined {
	const reset = resetToTemplate(slide);
	if (reset === slide) return undefined;
	const boxes = bodyOf(slide).children;
	const overwritesSuggestion = bodyOf(reset).children.some((after, index) => {
		const before = boxes[index];
		if (!before) return false;
		const suggested = suggestedAttributesOf(before);
		return Object.keys(changedAttributes(before, after)).some((name) => suggested.has(name));
	});
	return overwritesSuggestion ? undefined : reset;
}

/**
 * `transaction` with the boxes of the slide starting at `slidePos` made into
 * `boxes`, changing as little as it can: each box that holds what one of
 * `boxes` holds, in order, is kept, and given that box's attributes where
 * they differ; the others there are deleted, and the others of `boxes`
 * added where they go.
 */
function rearrangeBoxes(
	transaction: Transaction,
	slidePos: number,
	boxes: readonly Node[],
): Transaction {
	const slide = transaction.doc.nodeAt(slidePos);
	if (!slide) return transaction;
	const was = bodyOf(slide).children;
	const kept = keptInOrder(was, boxes);
	let at = firstBoxPos(slidePos);
	let [from, to] = [0, 0];
	while (from < was.length || to < boxes.length) {
		const before = was[from];
		const after = boxes[to];
		if (before && after && kept.get(from) === to) {
			setBoxAttributes(transaction, at, changedAttributes(before, after));
			at += after.nodeSize;
			from++;
			to++;
		} else if (before && !kept.has(from)) {
			transaction.delete(at, at + before.nodeSize);
			from++;
		} else if (after) {
			transaction.insert(at, after);
			at += after.nodeSize;
			to++;
		}
	}
	return transaction;
}

/**
 * Which of the boxes `was` are kept as which of `becomes`, by their places:
 * the most of them that hold the same, in the same order.
 */
function keptInOrder(was: readonly Node[], becomes: readonly Node[]): Map<number, number> {
	const holdsSame = (from: number, to: number) => {
		const [one, other] = [was[from], becomes[to]];
		return one !== undefined && other !== undefined && one.content.eq(other.content);
	};
	// How many can be kept of the boxes from each place in either on, by `from * width + to`.
	const width = becomes.length + 1;
	const most = new Array<number>((was.length + 1) * width).fill(0);
	const mostFrom = (from: number, to: number) => most[from * width + to] ?? 0;
	for (let from = was.length - 1; from >= 0; from--) {
		for (let to = becomes.length - 1; to >= 0; to--) {
			most[from * width + to] = holdsSame(from, to)
				? mostFrom(from + 1, to + 1) + 1
				: Math.max(mostFrom(from + 1, to), mostFrom(from, to + 1));
		}
	}
	const kept = new Map<number, number>();
	let [from, to] = [0, 0];
	while (from < was.length && to < becomes.length) {
		if (holdsSame(from, to)) kept.set(from++, to++);
		else if (mostFrom(from + 1, to) >= mostFrom(from, to + 1)) from++;
		else to++;
	}
	return kept;
}

/** The attributes `after` is drawn with that `before` isn't. */
function changedAttributes(before: Node, after: Node): Partial<BoxAttributes> {
	const was = boxAttributesOf(before);
	const becomes = boxAttributesOf(after);
	return Object.fromEntries(
		Object.entries(becomes).filter(
			([name, value]) => JSON.stringify(value) !== JSON.stringify(was[name as keyof BoxAttributes]),
		),
	) as Partial<BoxAttributes>;
}

/**
 * Why a member can't skip `slide` when presenting, or present it again, now:
 * a suggestion waits to do one or the other, and rejecting it would put back
 * what it replaced, undoing a change made in the meantime.
 */
export function skipBlocked(slide: Node): string | undefined {
	return suggestedAttributesOf(slide).has(SKIPPED)
		? "Accept or undo the suggestion on this slide to change whether it's skipped."
		: undefined;
}

/**
 * Skips the slide at `index` when the deck is presented, or presents it again
 * (`isSkipped`), as one change, which one undo takes back. While the member
 * is suggesting it is a suggestion, as a change of layout is. `undefined`
 * when the slide is so already, or `skipBlocked` says why it can't change.
 */
export function setSlideSkipped(
	state: EditorState,
	index: SlideIndex,
	skipped: boolean,
): Transaction | undefined {
	const slide = slidesOf(state.doc)[index];
	if (!slide || isSkipped(slide.node) === skipped || skipBlocked(slide.node)) return undefined;
	return asOneSuggestion(state.tr.setNodeAttribute(slide.pos, SKIPPED, skipped));
}

/** The attribute of a slide that says whether it is skipped (`isSkipped`). */
const SKIPPED = "skipped";

/** Returns the reason a member can't move or delete `slide` in `state`, if any. */
export function slideActionBlocked(
	state: EditorState,
	slide: Node,
	action: "move" | "delete",
): string | undefined {
	if (action === "delete" && state.doc.childCount <= 1) return "A deck needs at least one slide.";
	// Suggesting a move would leave two editable copies until somebody settles it.
	if (action === "move" && isSuggestChangesEnabled(state))
		return "Switch to Editing to move slides.";
	if (holdsSuggestion(slide)) return "Accept or undo the suggestions on this slide first.";
	return undefined;
}

/** Moves the slide at `from` to `to` with the caret in it, if the move is allowed. */
export function moveSlideTo(
	state: EditorState,
	from: SlideIndex,
	to: SlideIndex,
): Transaction | undefined {
	const slides = slidesOf(state.doc);
	const [moving, there] = [slides[from], slides[to]];
	if (!moving || !there || from === to || slideActionBlocked(state, moving.node, "move")) {
		return undefined;
	}
	const { node, pos } = moving;
	const moved = state.tr;
	// The step at the later place goes first, so the earlier place hasn't moved for the second.
	if (to > from) {
		moved.insert(there.pos + there.node.nodeSize, node).delete(pos, pos + node.nodeSize);
	} else {
		moved.delete(pos, pos + node.nodeSize).insert(there.pos, node);
	}
	const movedTo = to > from ? there.pos + there.node.nodeSize - node.nodeSize : there.pos;
	return moved.setSelection(TextSelection.near(moved.doc.resolve(firstBoxPos(movedTo))));
}

/** Removes the slide at `index` if the deck has another slide and the slide holds no pending suggestions. */
export function removeSlide(state: EditorState, index: SlideIndex): Transaction | undefined {
	const slide = slidesOf(state.doc)[index];
	if (!slide || slideActionBlocked(state, slide.node, "delete")) return undefined;
	return state.tr.delete(slide.pos, slide.pos + slide.node.nodeSize);
}

/**
 * Puts the image `src`, its words `alt`, in the box that starts at `boxPos`:
 * on its empty line, or on a line of its own after what it holds. `undefined`
 * when no box starts there any more.
 */
export function addImage(
	state: EditorState,
	boxPos: BoxPos,
	{ src, alt }: { src: string; alt: string },
): Transaction | undefined {
	const box = state.doc.nodeAt(boxPos);
	if (box?.type.name !== SLIDE_BOX) return undefined;
	const image = nodeOf(state.schema, "image", undefined, { src, alt });
	const first = box.firstChild;
	if (first?.type.name === "paragraph" && first.content.size === 0) {
		return state.tr.insert(inside(boxPos), image);
	}
	const end = boxPos + box.nodeSize - 1;
	return state.tr.insert(end, nodeOf(state.schema, "paragraph", image));
}

/** Where what the first child of a node starting at `pos` holds starts: past the node's own start and that child's. */
const inside = (pos: number) => pos + 2;

/** The attributes of a box that setting its frame writes: its frame, and a shape's outline, stretched with it. */
const FRAMING_WRITES: readonly (keyof BoxAttributes)[] = ["frame", "path"];

/**
 * Whether a suggestion waiting on `box` would move, resize or reshape it,
 * which keeps it where it is until somebody accepts or rejects it: rejecting
 * the suggestion puts back the frame and outline it replaced, which would
 * undo a move made in the meantime. A suggestion of anything else, on it or
 * on another box, holds nothing up.
 */
export function frameWaitsOnSuggestion(box: Node): boolean {
	const suggested = suggestedAttributesOf(box);
	return FRAMING_WRITES.some((name) => suggested.has(name));
}

/** Why a box can't be moved or resized now (see `frameWaitsOnSuggestion`), as the member is told it. */
export const BOX_FRAME_BLOCKED_WORDS =
	"Accept or undo the suggestion on this box to move or resize it.";

/**
 * Sets the frame of the box at `box`, on the slide starting at `slidePos`, to
 * `frame`, its shape, if it is one, stretched with it, and the columns of a
 * table in it made as much wider or narrower as it is. `undefined` when no
 * slide starts there, when it has no such box, when a suggestion waits to
 * move, resize or reshape the box (`frameWaitsOnSuggestion`), or when the box
 * is at `frame` already.
 *
 * Where a box sits is never a suggestion, so it is set at once, even while
 * the member is suggesting.
 */
export function setBoxFrame(
	state: EditorState,
	slidePos: SlidePos,
	box: BoxIndex,
	frame: Frame,
): Transaction | undefined {
	const slide = state.doc.nodeAt(slidePos);
	if (slide?.type.name !== SLIDE) return undefined;
	const placed = boxesOf(slide)[box];
	if (!placed || frameWaitsOnSuggestion(placed.node)) return undefined;
	const was = placed.attributes.frame;
	if (sameFrame(was, frame)) return undefined;
	const boxPos = slidePos + placed.startInSlide;
	// Its shape's path is stretched with it (`withFrame`).
	const framing = setBoxAttributes(state.tr, boxPos, { frame });
	return madeAsItIs(
		columnsStretched(framing, boxPos, placed.node, scaleOf(was.width, frame.width)),
	);
}

/** How much a side `before` long is stretched to be `after` long: not at all from a length of nothing. */
const scaleOf = (before: number, after: number) => (before === 0 ? 1 : after / before);

/**
 * `transaction` with the columns of each table in `box`, which starts at
 * `boxPos`, made `scale` times as wide, as its box is. A table whose columns
 * are given widths, as one from a PowerPoint file, is drawn that wide
 * whatever its box's width, so it follows its box only so.
 */
function columnsStretched(
	transaction: Transaction,
	boxPos: number,
	box: Node,
	scale: number,
): Transaction {
	if (scale === 1) return transaction;
	box.descendants((node, offset) => {
		const widths: unknown = node.attrs.colwidth;
		if (!Array.isArray(widths)) return true;
		const stretched = widths.map((width) =>
			typeof width === "number" ? Math.max(1, Math.round(width * scale)) : width,
		);
		transaction.setNodeAttribute(boxPos + 1 + offset, "colwidth", stretched);
		return false;
	});
	return transaction;
}

/**
 * Why a box can't be deleted now: the member is suggesting, and a deletion
 * is made at once, never as a suggestion, as where a box sits is, so a box
 * that isn't empty can't be deleted then; or a suggestion waits in the box,
 * which deleting what it holds would lose.
 */
export type BoxDeletionBlocked = "suggesting" | "suggestionPending";

export function boxDeletionBlocked(state: EditorState, box: Node): BoxDeletionBlocked | undefined {
	if (holdsSuggestion(box)) return "suggestionPending";
	if (isSuggestChangesEnabled(state) && !isEmptyBox(box)) return "suggesting";
	return undefined;
}

/**
 * Whether `box` draws nothing: no fill, outline or shape, and holding only
 * empty lines, or one table every cell of which holds only empty lines, as a
 * box for text or a table added by hand and left so, which is added at once
 * even while the member is suggesting (`addBox`), and so can be deleted then.
 * Any other block draws something even when empty, as a list's bullet or a
 * quote's bar does.
 */
function isEmptyBox(box: Node): boolean {
	const { fill, stroke, path } = boxAttributesOf(box);
	if (fill || stroke || path) return false;
	const [only] = box.children;
	if (box.childCount === 1 && only?.type.name === "table") {
		return only.children.every((row) => row.children.every(holdsOnlyEmptyLines));
	}
	return holdsOnlyEmptyLines(box);
}

/** Whether every block `holder` holds is a paragraph with nothing on it. */
const holdsOnlyEmptyLines = (holder: Node) =>
	holder.children.every((block) => block.type.name === "paragraph" && block.content.size === 0);

/** Why a box can't be deleted now, as the member is told it. */
export const BOX_DELETION_BLOCKED_WORDS: Record<BoxDeletionBlocked, string> = {
	suggesting: "Turn off Suggesting to delete a box.",
	suggestionPending: "Accept or undo the suggestions in this box to delete it.",
};

/**
 * Deletes the box at `box` from the slide starting at `slidePos`, for
 * everybody, with what it holds: one change, which one undo brings back
 * whole. The caret goes to the start of the nearest box left on the slide,
 * the next or else the one before, or else to its notes.
 *
 * Like setting a box's frame, it is never a suggestion. `undefined` when no
 * slide starts there, when it has no such box, or when `boxDeletionBlocked`
 * says why the box can't be deleted.
 */
export function deleteBox(
	state: EditorState,
	slidePos: SlidePos,
	box: BoxIndex,
): Transaction | undefined {
	const slide = state.doc.nodeAt(slidePos);
	if (slide?.type.name !== SLIDE) return undefined;
	const deleted = boxesOf(slide)[box];
	if (!deleted || boxDeletionBlocked(state, deleted.node)) return undefined;
	const boxPos = slidePos + deleted.startInSlide;
	const deleting = state.tr.delete(boxPos, boxPos + deleted.node.nodeSize);
	const left = deleting.doc.nodeAt(slidePos);
	if (!left) return madeAsItIs(deleting);
	const boxesLeft = boxesOf(left);
	const nearest = boxesLeft[box] ?? boxesLeft[box - 1];
	const caretFrom = slidePos + (nearest?.startInSlide ?? notesStartInSlide(left));
	return madeAsItIs(deleting.setSelection(TextSelection.near(deleting.doc.resolve(caretFrom + 1))));
}

declare const slidePointBrand: unique symbol;

/** A point on a slide, in its pixels from its top left corner, as against a point in the window. */
export type SlidePoint = { readonly x: number; readonly y: number } & {
	readonly [slidePointBrand]: true;
};

/** The point `x` across and `y` down a slide, in its pixels. */
export const slidePoint = (x: number, y: number): SlidePoint => ({ x, y }) as SlidePoint;

/** How big a box is across and down, in a slide's pixels. */
type BoxSize = Pick<Frame, "width" | "height">;

/** How big a box for text added by hand is: room for a line of a few words. */
const NEW_TEXT_BOX: BoxSize = { width: 20 * SLIDE_UNIT, height: 3 * SLIDE_UNIT };

/** How big a table added by hand is: room for a few words in each of its three columns, and a line in each of its three rows. */
const NEW_TABLE_BOX: BoxSize = { width: 30 * SLIDE_UNIT, height: 11 * SLIDE_UNIT };

/** The most of its slide an image added by hand takes: half of it each way. */
const LARGEST_NEW_IMAGE_BOX: BoxSize = { width: SLIDE_WIDTH / 2, height: SLIDE_HEIGHT / 2 };

/** The least the shorter side of an image added by hand is, in a slide's pixels, so a tiny image can still be seen and taken hold of. */
const NEW_IMAGE_BOX_SHORTER_SIDE = 3 * SLIDE_UNIT;

/** How big an image added by hand is when it has no size of its own, as a drawing in SVG may not: 4 by 3. */
const NEW_UNSIZED_IMAGE_BOX: BoxSize = { width: 20 * SLIDE_UNIT, height: 15 * SLIDE_UNIT };

/**
 * Adds an empty box for text, for nothing in particular, to the slide
 * starting at `slidePos`, with the caret in it: where `addBox` puts a box. It
 * holds no words until the member types them, and so can be deleted while it
 * holds none (`boxDeletionBlocked`). `undefined` when no slide starts there.
 */
export function addTextBox(
	state: EditorState,
	slidePos: SlidePos,
	at: SlidePoint | undefined,
): Transaction | undefined {
	const added = addBox(state, slidePos, at, { role: null, content: [], size: NEW_TEXT_BOX });
	return added && withCaretIn(added);
}

/**
 * Adds an empty table, a row of headers over two rows, in three columns, as
 * the Table layout's box starts with (`newTable`), in a box of its own for
 * nothing in particular, to the slide starting at `slidePos`, with the caret
 * in its first cell: where `addBox` puts a box. `undefined` when no slide
 * starts there.
 */
export function addTableBox(
	state: EditorState,
	slidePos: SlidePos,
	at: SlidePoint | undefined,
): Transaction | undefined {
	const table = newTable(state.schema);
	const added = addBox(state, slidePos, at, { role: null, content: [table], size: NEW_TABLE_BOX });
	return added && withCaretIn(added);
}

/** How big an image is, across and down, in its own pixels. */
export interface ImageSize {
	readonly width: number;
	readonly height: number;
}

/**
 * Adds the image `src`, its words `alt`, in a box of its own, for an image,
 * to the slide starting at `slidePos`: where `addBox` puts a box. The image is
 * all its only line holds, so it fills the box (see `screens/slides.css`), and the box
 * has its proportions (`newImageBoxSize`), from `naturalSize`, if it says.
 * The caret stays where it was, as the member may have gone on to another
 * slide while the image uploaded. `undefined` when no slide starts there.
 */
export function addImageBox(
	state: EditorState,
	slidePos: SlidePos,
	at: SlidePoint | undefined,
	{ src, alt, naturalSize }: { src: string; alt: string; naturalSize: ImageSize | undefined },
): Transaction | undefined {
	const line = nodeOf(
		state.schema,
		"paragraph",
		nodeOf(state.schema, "image", undefined, { src, alt }),
	);
	const size = newImageBoxSize(naturalSize);
	return addBox(state, slidePos, at, { role: "image", content: [line], size })?.adding;
}

/**
 * How big a box for an image `naturalSize` big is when it is added, in the
 * image's proportions as near as whole pixels go: as big as the image, or
 * larger where its shorter side would be under `NEW_IMAGE_BOX_SHORTER_SIDE`,
 * then made smaller to fit in `LARGEST_NEW_IMAGE_BOX`, which a long, thin
 * image's shorter side may leave under that. The proportions give way where
 * that leaves a side under a pixel, which is made a pixel, so the box can be
 * seen, as a 4000 by 2 image's box is 480 by 1. An image with no size of its
 * own is `NEW_UNSIZED_IMAGE_BOX`.
 */
function newImageBoxSize(naturalSize: ImageSize | undefined): BoxSize {
	const { width = 0, height = 0 } = naturalSize ?? {};
	if (!(width > 0 && height > 0)) return NEW_UNSIZED_IMAGE_BOX;
	const seen = Math.max(1, NEW_IMAGE_BOX_SHORTER_SIDE / Math.min(width, height));
	const fitting = Math.min(
		LARGEST_NEW_IMAGE_BOX.width / width,
		LARGEST_NEW_IMAGE_BOX.height / height,
	);
	const scale = Math.min(seen, fitting);
	return {
		width: Math.max(1, Math.round(width * scale)),
		height: Math.max(1, Math.round(height * scale)),
	};
}

/** A box to add by hand: what it is for, what it holds, and how big it is. */
interface BoxToAdd {
	role: BoxRole | null;
	content: readonly Node[];
	size: BoxSize;
}

/** The change adding a box (`addBox`), and where the box starts in its document. */
interface AddingBox {
	adding: Transaction;
	boxPos: BoxPos;
}

/**
 * Adds a box for `role`, holding `content`, `size` big, to the slide starting
 * at `slidePos`, over its other boxes: its top left corner at `at`, kept on
 * the slide, or, without it, where a box with no place said goes
 * (`freeMiddleFrame`). Like setting a box's frame, it is made at once, for
 * everybody, even while the member is suggesting, so a box for text or a
 * table can be deleted the same way while it is still empty
 * (`boxDeletionBlocked`). `undefined` when no slide starts there.
 */
function addBox(
	state: EditorState,
	slidePos: SlidePos,
	at: SlidePoint | undefined,
	{ role, content, size }: BoxToAdd,
): AddingBox | undefined {
	const slide = state.doc.nodeAt(slidePos);
	if (slide?.type.name !== SLIDE) return undefined;
	const frame = at ? frameOnSlide(at, size) : freeMiddleFrame(slide, size);
	const box = newBox(state.schema, { frame, role }, content);
	// The end of the slide's body, past the slide's own start and the boxes it holds.
	const boxPos = (slidePos + 1 + bodyOf(slide).nodeSize - 1) as BoxPos;
	return { adding: madeAsItIs(state.tr.insert(boxPos, box)), boxPos };
}

/** The change adding a box, with the caret at the first place text can go in the box. */
const withCaretIn = ({ adding, boxPos }: AddingBox): Transaction =>
	adding.setSelection(TextSelection.near(adding.doc.resolve(boxPos + 1)));

/** A frame `size` big with its top left corner at the point `x` across and `y` down, or as near it as keeps it on the slide. */
const frameOnSlide = ({ x, y }: { x: number; y: number }, { width, height }: BoxSize): Frame => ({
	x: Math.round(Math.min(Math.max(x, 0), SLIDE_WIDTH - width)),
	y: Math.round(Math.min(Math.max(y, 0), SLIDE_HEIGHT - height)),
	width,
	height,
});

/**
 * Where a box `size` big added to `slide` with no place said goes: the first
 * of the places such a box may go (`middlePlaces`) where it covers the least
 * of the boxes added so before it, those each at one of those places for its
 * own size. So a run of boxes for text goes in the slide's middle, then a
 * step down from each, and in the middle again once they reach the slide's
 * foot; and a box of another size goes clear of the boxes added so where the
 * slide has room for it, and else over as little of them as it can. A box
 * anywhere else, as one a layout placed, is no box added so, and the new box
 * may go over it.
 */
function freeMiddleFrame(slide: Node, size: BoxSize): Frame {
	const addedSo = boxesOf(slide)
		.map(({ attributes }) => attributes.frame)
		.filter((frame) => middlePlaces(frame).some((place) => sameFrame(place, frame)));
	const coveredAt = (place: Frame) =>
		addedSo.reduce((covered, frame) => covered + overlapArea(place, frame), 0);
	return middlePlaces(size).reduce((best, place) =>
		coveredAt(place) < coveredAt(best) ? place : best,
	);
}

/**
 * The places a box `size` big added with no place said may go, in the order
 * they are tried: across the slide's middle, at its middle, then a step down
 * at a time, as far down as the slide goes. A step is the box's height and a
 * unit, so a box at one place doesn't cover one at the place before.
 */
function middlePlaces(size: BoxSize): Frame[] {
	const step = size.height + SLIDE_UNIT;
	let place = frameOnSlide(
		{ x: (SLIDE_WIDTH - size.width) / 2, y: (SLIDE_HEIGHT - size.height) / 2 },
		size,
	);
	const places = [place];
	for (;;) {
		const below = frameOnSlide({ x: place.x, y: place.y + step }, size);
		if (sameFrame(below, place)) return places;
		places.push(below);
		place = below;
	}
}

/** How much of a slide lies under both `one` and `other`, in its square pixels. */
function overlapArea(one: Frame, other: Frame): number {
	const across = Math.min(one.x + one.width, other.x + other.width) - Math.max(one.x, other.x);
	const down = Math.min(one.y + one.height, other.y + other.height) - Math.max(one.y, other.y);
	return Math.max(0, across) * Math.max(0, down);
}

/**
 * The deck as it reads with every suggestion in it left out, as it reads
 * until somebody accepts one: what somebody proposes adding is not in it, and
 * what they propose removing still is.
 */
export function asItReadsNow(deck: Node): Node {
	let reverted = deck;
	revertSuggestions(EditorState.create({ doc: deck }), (transaction) => {
		reverted = transaction.doc;
	});
	return reverted;
}
