import { Schema } from "effect";
import { type Doc, type Array as SharedArray, Map as SharedMap } from "yjs";
import {
	type Artboard,
	type ArtboardPlace,
	artboardSchema,
	type Board,
	boardSchema,
} from "./boards.ts";

export const LIVE_BOARD_SCHEMA = 1;
export const BOARD_CHANGE_REFUSED = "board-change-refused";

export const LIVE_BOARD_ARTBOARDS = "artboards";
/** Artboard ids, back to front. */
export const LIVE_BOARD_ORDER = "order";

/** Seeds an empty live board from a file version. */
export function seedLiveBoard(doc: Doc, board: Board): void {
	doc.transact(() => {
		const artboards = doc.getMap(LIVE_BOARD_ARTBOARDS);
		const order = doc.getArray<string>(LIVE_BOARD_ORDER);
		if (artboards.size || order.length) throw new Error("The live board is already populated");
		for (const { id, name, x, y, width, height, revision } of board.artboards) {
			artboards.set(id, new SharedMap(Object.entries({ name, x, y, width, height, revision })));
		}
		order.push(board.artboards.map(({ id }) => id));
	});
}

/** Applies a bot change without replacing fields that members may be editing. */
export function writeBoardToLive(doc: Doc, board: Board): void {
	doc.transact(() => {
		const artboards = doc.getMap<SharedMap<string | number>>(LIVE_BOARD_ARTBOARDS);
		const wanted = board.artboards.map(({ id }) => id);
		const previous = boardFromLive(doc).artboards;
		for (const id of artboards.keys()) if (!wanted.includes(id)) removeLiveArtboard(doc, id);
		for (const { id, ...fields } of board.artboards) {
			const current = artboards.get(id);
			if (!current) {
				artboards.set(id, new SharedMap<string | number>(Object.entries(fields)));
				continue;
			}
			for (const [key, value] of Object.entries(fields)) {
				if (current.get(key) !== value) current.set(key, value);
			}
		}
		// Concurrent reorders can leave duplicate entries. A field edit leaves those alone.
		if (
			previous.length === wanted.length &&
			previous.every(({ id }, index) => id === wanted[index])
		)
			return;
		const order = doc.getArray<string>(LIVE_BOARD_ORDER);
		for (const [index, id] of wanted.entries()) {
			if (order.get(index) === id) continue;
			deleteOrderEntries(order, id);
			order.insert(index, [id]);
		}
		if (order.length > wanted.length) order.delete(wanted.length, order.length - wanted.length);
	});
}

/** Reads the first occurrence of each present id, then any unlisted artboards by id. Throws on malformed artboards. */
export function boardFromLive(doc: Doc): Board {
	const artboards = doc.getMap(LIVE_BOARD_ARTBOARDS);
	const sharedOrder = doc.getArray<string>(LIVE_BOARD_ORDER);
	const order = sharedOrder.toArray();
	// Root types are implicit on the wire. Reject sequence entries in a map and map keys in an array.
	if (
		doc.share.size !== 2 ||
		artboards._length ||
		sharedOrder._map.size ||
		order.some((id) => typeof id !== "string")
	)
		throw new Error("Invalid live board roots");
	// Concurrent reorders can leave duplicates, and a removal can leave a stale id.
	const orderedIds = new Set(order.filter((id) => artboards.has(id)));
	const ids = [...orderedIds, ...unlistedArtboardIds(artboards, orderedIds)];
	return { artboards: ids.map((id) => readArtboard(id, artboards.get(id))) };
}

/** Changes only the supplied coordinates and sizes. */
export function moveLiveArtboard(doc: Doc, id: string, place: Partial<ArtboardPlace>): void {
	doc.transact(() => {
		const artboard = doc.getMap<SharedMap<number | string>>(LIVE_BOARD_ARTBOARDS).get(id);
		if (!artboard) return;
		for (const field of ["x", "y", "width", "height"] as const) {
			const value = place[field];
			if (value !== undefined) artboard.set(field, value);
		}
	});
}

export function renameLiveArtboard(doc: Doc, id: string, name: string): void {
	doc.transact(() => {
		doc.getMap<SharedMap<number | string>>(LIVE_BOARD_ARTBOARDS).get(id)?.set("name", name);
	});
}

export function removeLiveArtboard(doc: Doc, id: string): void {
	doc.transact(() => {
		doc.getMap(LIVE_BOARD_ARTBOARDS).delete(id);
		deleteOrderEntries(doc.getArray<string>(LIVE_BOARD_ORDER), id);
	});
}

export function bringLiveArtboardToFront(doc: Doc, id: string): void {
	doc.transact(() => {
		const artboards = doc.getMap(LIVE_BOARD_ARTBOARDS);
		if (!artboards.has(id)) return;
		const order = doc.getArray<string>(LIVE_BOARD_ORDER);
		deleteOrderEntries(order, id);
		// Keep any unlisted artboards behind the one being brought to the front.
		const orderedIds = new Set(order.toArray()).add(id);
		order.push([...unlistedArtboardIds(artboards, orderedIds), id]);
	});
}

export function sendLiveArtboardToBack(doc: Doc, id: string): void {
	doc.transact(() => {
		if (!doc.getMap(LIVE_BOARD_ARTBOARDS).has(id)) return;
		const order = doc.getArray<string>(LIVE_BOARD_ORDER);
		deleteOrderEntries(order, id);
		order.unshift([id]);
	});
}

const isBoard = Schema.is(boardSchema);
const isArtboard = Schema.is(artboardSchema);

/** Checks a member's projected change. Replacing an id counts as adding an artboard. */
export function liveBoardChangeRefusal(
	before: Board,
	after: Board,
): "invalid-board" | "artboard-added" | "artboard-revision-changed" | undefined {
	if (!isBoard(after)) return "invalid-board";
	const revisions = new Map(before.artboards.map(({ id, revision }) => [id, revision]));
	for (const { id, revision } of after.artboards) {
		const previous = revisions.get(id);
		if (previous === undefined) return "artboard-added";
		if (previous !== revision) return "artboard-revision-changed";
	}
	return undefined;
}

function readArtboard(id: string, fields: unknown): Artboard {
	if (!(fields instanceof SharedMap) || fields.size !== 6 || fields._length)
		throw new Error(`Invalid live artboard map for ${id}`);
	const artboard = {
		id,
		name: fields.get("name"),
		x: fields.get("x"),
		y: fields.get("y"),
		width: fields.get("width"),
		height: fields.get("height"),
		revision: fields.get("revision"),
	};
	if (!isArtboard(artboard)) throw new Error(`Invalid live artboard fields for ${id}`);
	return artboard;
}

function unlistedArtboardIds(artboards: SharedMap<unknown>, orderedIds: Set<string>): string[] {
	return [...artboards.keys()].filter((id) => !orderedIds.has(id)).sort();
}

function deleteOrderEntries(order: SharedArray<string>, id: string): void {
	const ids = order.toArray();
	for (let index = ids.length - 1; index >= 0; index--) {
		if (ids[index] === id) order.delete(index);
	}
}
