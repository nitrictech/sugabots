import { expect, it, vi } from "vitest";
import { applyUpdate, Doc, encodeStateAsUpdate, type Map as SharedMap } from "yjs";
import type { Artboard, Board } from "./boards.ts";
import { MAX_LIVE_DOCUMENT_BYTES } from "./files.ts";
import {
	addLiveNote,
	boardFromLive,
	bringLiveArtboardToFront,
	editLiveNote,
	LIVE_BOARD_ARTBOARDS,
	LIVE_BOARD_ORDER,
	liveBoardChangeRefusal,
	moveLiveArtboard,
	removeLiveArtboard,
	removeLiveNote,
	renameLiveArtboard,
	seedLiveBoard,
	sendLiveArtboardToBack,
	writeBoardToLive,
} from "./live-board.ts";

const back: Artboard = {
	id: "0199a3a0-0000-7000-8000-000000000003",
	name: "Home",
	x: 0,
	y: 0,
	width: 400,
	height: 300,
	revision: "a".repeat(64),
};
const middle: Artboard = {
	...back,
	id: "0199a3a0-0000-7000-8000-000000000002",
	name: "About",
	x: 80,
};
const front: Artboard = {
	...back,
	id: "0199a3a0-0000-7000-8000-000000000001",
	name: "Contact",
	y: 80,
};
const board: Board = { notes: [], artboards: [back, middle, front] };

it("accepts a member adding, moving, editing and removing a sticky note", () => {
	const doc = seededDoc();
	const note = {
		id: back.id,
		x: 0,
		y: 0,
		width: 220,
		text: "Try more contrast",
		color: "yellow",
	} as const;
	addLiveNote(doc, note);
	expect(boardFromLive(doc).notes).toEqual([note]);
	expect(liveBoardChangeRefusal(board, boardFromLive(doc))).toBeUndefined();
	editLiveNote(doc, note.id, { x: 100, text: "Looks good" });
	expect(boardFromLive(doc).notes).toEqual([{ ...note, x: 100, text: "Looks good" }]);
	expect(liveBoardChangeRefusal(board, boardFromLive(doc))).toBeUndefined();
	removeLiveNote(doc, note.id);
	expect(boardFromLive(doc)).toEqual(board);
});
function seededDoc() {
	const doc = new Doc();
	seedLiveBoard(doc, board);
	return doc;
}

function replicas() {
	const first = seededDoc();
	const second = new Doc();
	applyUpdate(second, encodeStateAsUpdate(first));
	return { first, second };
}

function exchangeUpdates(first: Doc, second: Doc) {
	const firstUpdate = encodeStateAsUpdate(first);
	const secondUpdate = encodeStateAsUpdate(second);
	applyUpdate(first, secondUpdate);
	applyUpdate(second, firstUpdate);
}

it("seeds and reads a board in back-to-front order", () => {
	const doc = new Doc();
	const onUpdate = vi.fn();
	doc.on("update", onUpdate);
	seedLiveBoard(doc, board);
	expect(onUpdate).toHaveBeenCalledTimes(1);
	expect(boardFromLive(doc)).toEqual(board);
});

it("keeps the encoded state of a long drag within the live document byte limit", () => {
	const doc = seededDoc();
	for (let x = 1; x <= 10_000; x++) moveLiveArtboard(doc, back.id, { x });
	expect(boardFromLive(doc).artboards[0]?.x).toBe(10_000);
	expect(encodeStateAsUpdate(doc).byteLength).toBeLessThan(MAX_LIVE_DOCUMENT_BYTES);
});

it("uses the first present occurrence and appends unlisted artboards by id", () => {
	const doc = seededDoc();
	const order = doc.getArray<string>(LIVE_BOARD_ORDER);
	order.delete(0, order.length);
	order.push(["removed", back.id, back.id]);
	expect(boardFromLive(doc).artboards).toEqual([back, front, middle]);
	bringLiveArtboardToFront(doc, back.id);
	expect(boardFromLive(doc).artboards).toEqual([front, middle, back]);
});

it("throws when stored artboard fields are invalid", () => {
	const doc = seededDoc();
	doc.getMap<SharedMap<unknown>>(LIVE_BOARD_ARTBOARDS).get(middle.id)?.set("width", 0);
	expect(() => boardFromLive(doc)).toThrow();
});

it.each([
	{
		name: "moves and resizes only the supplied fields",
		change: (doc: Doc) => moveLiveArtboard(doc, middle.id, { x: -24, width: 640 }),
		expected: [back, { ...middle, x: -24, width: 640 }, front],
	},
	{
		name: "renames an artboard",
		change: (doc: Doc) => renameLiveArtboard(doc, middle.id, "About us"),
		expected: [back, { ...middle, name: "About us" }, front],
	},
	{
		name: "removes an artboard",
		change: (doc: Doc) => removeLiveArtboard(doc, middle.id),
		expected: [back, front],
	},
	{
		name: "brings an artboard to the front",
		change: (doc: Doc) => bringLiveArtboardToFront(doc, middle.id),
		expected: [back, front, middle],
	},
	{
		name: "sends an artboard to the back",
		change: (doc: Doc) => sendLiveArtboardToBack(doc, middle.id),
		expected: [middle, back, front],
	},
])("$name in one update", ({ change, expected }) => {
	const doc = seededDoc();
	const onUpdate = vi.fn();
	doc.on("update", onUpdate);
	change(doc);
	const after = boardFromLive(doc);
	expect(after.artboards).toEqual(expected);
	expect(liveBoardChangeRefusal(board, after)).toBeUndefined();
	expect(onUpdate).toHaveBeenCalledTimes(1);
});

it("removes all order entries for an artboard", () => {
	const doc = seededDoc();
	const order = doc.getArray<string>(LIVE_BOARD_ORDER);
	order.push([middle.id]);
	removeLiveArtboard(doc, middle.id);
	expect(order.toArray()).toEqual([back.id, front.id]);
});

it("keeps a concurrent move and rename of the same artboard", () => {
	const { first, second } = replicas();
	moveLiveArtboard(first, middle.id, { y: 100 });
	renameLiveArtboard(second, middle.id, "About us");
	exchangeUpdates(first, second);
	const expected = { notes: [], artboards: [back, { ...middle, y: 100, name: "About us" }, front] };
	expect(boardFromLive(first)).toEqual(expected);
	expect(boardFromLive(second)).toEqual(expected);
});

it("converges after concurrent reorders of the same artboard", () => {
	const { first, second } = replicas();
	bringLiveArtboardToFront(first, middle.id);
	sendLiveArtboardToBack(second, middle.id);
	exchangeUpdates(first, second);
	const expected = { notes: [], artboards: [middle, back, front] };
	expect(boardFromLive(first)).toEqual(expected);
	expect(boardFromLive(second)).toEqual(expected);
});

it("keeps an artboard removed when another member concurrently moves it", () => {
	const { first, second } = replicas();
	removeLiveArtboard(first, middle.id);
	moveLiveArtboard(second, middle.id, { x: 100 });
	exchangeUpdates(first, second);
	const expected = { notes: [], artboards: [back, front] };
	expect(boardFromLive(first)).toEqual(expected);
	expect(boardFromLive(second)).toEqual(expected);
});

const added = { ...front, id: "0199a3a0-0000-7000-8000-000000000004" };

it("keeps a member's concurrent move while a bot replaces HTML and changes the artboards and their order", () => {
	const { first, second } = replicas();
	moveLiveArtboard(first, middle.id, { x: 240 });
	const revised = { ...middle, revision: "b".repeat(64) };
	writeBoardToLive(second, { notes: [], artboards: [revised, added, back] });
	exchangeUpdates(first, second);
	const expected = { notes: [], artboards: [{ ...revised, x: 240 }, added, back] };
	expect(boardFromLive(first)).toEqual(expected);
	expect(boardFromLive(second)).toEqual(expected);
});

it.each([
	{ reason: "artboard-added", artboards: [...board.artboards, added] },
	{ reason: "artboard-added", artboards: [back, middle, added] },
	{
		reason: "artboard-revision-changed",
		artboards: [back, middle, { ...front, revision: "b".repeat(64) }],
	},
	{ reason: "invalid-board", artboards: [back, middle, { ...front, width: 0 }] },
])("refuses a member change with $reason", ({ artboards, reason }) => {
	expect(liveBoardChangeRefusal(board, { notes: [], artboards })).toBe(reason);
});
