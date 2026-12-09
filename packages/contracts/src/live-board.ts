import { Schema } from "effect";
import { type Doc, type Array as SharedArray, Map as SharedMap } from "yjs";
import {
	type Artboard,
	type ArtboardPlace,
	artboardSchema,
	type Board,
	boardDesignSystemSchema,
	boardSchema,
	MAX_STICKY_NOTES,
	type StickyNote,
	stickyNoteSchema,
} from "./boards.ts";
import { MAX_FILE_CONTENT_CHARACTERS } from "./files.ts";

export const LIVE_BOARD_SCHEMA = 3;
export const BOARD_CHANGE_REFUSED = "board-change-refused";

export const LIVE_BOARD_ARTBOARDS = "artboards";
/** Artboard ids, back to front. */
export const LIVE_BOARD_ORDER = "order";

const LIVE_BOARD_METADATA = "metadata";
const designSystemKey = "designSystem";
const readDesignSystem = Schema.decodeUnknownSync(boardDesignSystemSchema, {
	onExcessProperty: "error",
});
function sameDesignSystem(before: Board, after: Board) {
	return (
		before.designSystem?.fileId === after.designSystem?.fileId &&
		before.designSystem?.version === after.designSystem?.version
	);
}
const LIVE_BOARD_NOTES = "notes";
export function addLiveNote(doc: Doc, { id, ...fields }: StickyNote) {
	doc.getMap(LIVE_BOARD_NOTES).set(id, new SharedMap(Object.entries(fields)));
}
export function editLiveNote(doc: Doc, id: string, change: Partial<Omit<StickyNote, "id">>) {
	const fields = doc.getMap<SharedMap<string | number>>(LIVE_BOARD_NOTES).get(id);
	if (!fields) return;
	doc.transact(() => {
		for (const [key, value] of Object.entries(change)) {
			if (fields.get(key) !== value) fields.set(key, value);
		}
	});
}
export function removeLiveNote(doc: Doc, id: string) {
	doc.getMap(LIVE_BOARD_NOTES).delete(id);
}

/** Seeds an empty live board from a file version. */
export function seedLiveBoard(doc: Doc, board: Board): void {
	doc.transact(() => {
		const artboards = doc.getMap(LIVE_BOARD_ARTBOARDS);
		const order = doc.getArray<string>(LIVE_BOARD_ORDER);
		if (
			artboards.size ||
			order.length ||
			doc.getMap(LIVE_BOARD_NOTES).size ||
			doc.getMap(LIVE_BOARD_METADATA).size
		)
			throw new Error("The live board is already populated");
		for (const { id, name, x, y, width, height, revision } of board.artboards) {
			artboards.set(id, new SharedMap(Object.entries({ name, x, y, width, height, revision })));
		}
		if (board.designSystem)
			doc.getMap(LIVE_BOARD_METADATA).set(designSystemKey, board.designSystem);
		for (const note of board.notes) addLiveNote(doc, note);
		order.push(board.artboards.map(({ id }) => id));
	});
}

/** Applies a bot change without replacing fields that members may be editing. */
export function writeBoardToLive(doc: Doc, board: Board): void {
	doc.transact(() => {
		const artboards = doc.getMap<SharedMap<string | number>>(LIVE_BOARD_ARTBOARDS);
		const wanted = board.artboards.map(({ id }) => id);
		const before = boardFromLive(doc);
		if (!sameDesignSystem(before, board)) {
			const metadata = doc.getMap(LIVE_BOARD_METADATA);
			if (board.designSystem) metadata.set(designSystemKey, board.designSystem);
			else metadata.delete(designSystemKey);
		}
		const previous = before.artboards;
		const notes = doc.getMap<SharedMap<unknown>>(LIVE_BOARD_NOTES);
		const wantedNotes = new Set(board.notes.map((note) => note.id));
		for (const id of notes.keys()) if (!wantedNotes.has(id)) removeLiveNote(doc, id);
		for (const { id, ...fields } of board.notes) {
			const current = notes.get(id);
			if (!current) addLiveNote(doc, { id, ...fields });
			else {
				if (!fields.artboardId && current.has("artboardId")) current.delete("artboardId");
				editLiveNote(doc, id, fields);
			}
		}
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
	const notes = doc.getMap(LIVE_BOARD_NOTES);
	const metadata = doc.getMap(LIVE_BOARD_METADATA);
	// Root types are implicit on the wire. Reject sequence entries in a map and map keys in an array.
	if (
		notes._length ||
		notes.size > MAX_STICKY_NOTES ||
		metadata._length ||
		metadata.size !== Number(metadata.has(designSystemKey)) ||
		doc.share.size !== 4 ||
		artboards._length ||
		sharedOrder._map.size ||
		order.some((id) => typeof id !== "string")
	)
		throw new Error("Invalid live board roots");
	// Concurrent reorders can leave duplicates, and a removal can leave a stale id.
	const orderedIds = new Set(order.filter((id) => artboards.has(id)));
	const ids = [...orderedIds, ...unlistedArtboardIds(artboards, orderedIds)];
	const stickyNotes = [...notes.keys()].sort().map((id) => {
		if (!canonicalId(id)) throw new Error("Invalid sticky note id");
		const fields = notes.get(id);
		if (!(fields instanceof SharedMap) || fields._length || fields.has("id"))
			throw new Error("Invalid live sticky note map");
		return readNote({ ...Object.fromEntries(fields.entries()), id });
	});
	return {
		...(metadata.has(designSystemKey) && {
			designSystem: readDesignSystem(metadata.get(designSystemKey)),
		}),
		notes: stickyNotes,
		artboards: ids.map((id) => readArtboard(id, artboards.get(id))),
	};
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

const canonicalId = Schema.is(Schema.String.check(Schema.isUUID(), Schema.isLowercased()));
const readNote = Schema.decodeUnknownSync(stickyNoteSchema, { onExcessProperty: "error" });
const isBoard = Schema.is(boardSchema);
const isArtboard = Schema.is(artboardSchema);

/** Checks a member's projected change. Replacing an id counts as adding an artboard. */
export function liveBoardChangeRefusal(
	before: Board,
	after: Board,
):
	| "invalid-board"
	| "design-system-changed"
	| "artboard-added"
	| "artboard-revision-changed"
	| undefined {
	if (!isBoard(after)) return "invalid-board";
	const length = JSON.stringify(after).length;
	if (length > MAX_FILE_CONTENT_CHARACTERS && length >= JSON.stringify(before).length)
		return "invalid-board";
	if (!sameDesignSystem(before, after)) return "design-system-changed";
	const revisions = new Map(before.artboards.map(({ id, revision }) => [id, revision]));
	for (const { id, revision } of after.artboards) {
		const previous = revisions.get(id);
		if (previous === undefined) return "artboard-added";
		if (previous !== revision) return "artboard-revision-changed";
	}
	return undefined;
}

function readArtboard(id: string, fields: unknown): Artboard {
	if (!canonicalId(id) || !(fields instanceof SharedMap) || fields.size !== 6 || fields._length)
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
