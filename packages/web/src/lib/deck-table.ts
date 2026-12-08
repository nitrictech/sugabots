import { isSuggestChangesEnabled } from "@handlewithcare/prosemirror-suggest-changes";
import {
	holdsSuggestion,
	NARROWEST_SLIDE_TABLE_COLUMN,
	SUGGESTED_DELETION,
	SUGGESTED_INSERTION,
} from "@sugabots/contracts/live-document";
import { boxAttributesOf, SLIDE_BOX } from "@sugabots/contracts/live-slides";
import type { Node, ResolvedPos } from "@tiptap/pm/model";
import type { EditorState, Selection, Transaction } from "@tiptap/pm/state";
import {
	addColumn,
	addRow,
	CellSelection,
	cellAround,
	removeColumn,
	removeRow,
	rowIsHeader,
	TableMap,
	type TableRect,
	tableNodeTypes,
} from "@tiptap/pm/tables";
import { type FollowedNode, followNode, whereFollowedNodeIs } from "./followed-node.ts";

/*
 * The rows and columns of a table on a slide of a deck, changed by hand where
 * some of its cells are (`TableCells`): a row added above or below them, a
 * column added left or right of them, and the rows or columns they are in
 * deleted. Each change is one transaction, made with the table operations
 * ProseMirror has (prosemirror-tables), at once, for everybody: while the
 * member is suggesting, or while a suggestion waits to add or delete rows or
 * columns of the table, none can be made (`TableChangeBlocked`).
 *
 * A change made here leaves a table at least one row and one column. A table
 * whose first row is a header row keeps it first, all header cells: no row
 * goes above it, and it can't be deleted. A row that had a plain cell and is
 * left with header cells alone by deleting columns has its own cells made
 * plain cells, so it doesn't read as a header row.
 *
 * A table whose columns are given widths, as one from a PowerPoint file, is
 * drawn that wide whatever its box's width (see `setBoxFrame` in `deck.ts`),
 * each column at least `NARROWEST_SLIDE_TABLE_COLUMN` wide, so it is kept as
 * wide as it is drawn: a column added takes the width of the one it is added
 * beside, a column deleted gives its width back, and the columns are then
 * made as much wider or narrower as keeps the table's width, none narrower
 * than that. A table with no widths is as wide as its box, and one with
 * widths on only some of its columns keeps them as they are. A column can't
 * be added to a table too narrow for one more.
 */

/** How a change is made, and when it can't be. */
interface TableChangeRule {
	/** Why the change can't be made where the cells of `table` are, if it can't. */
	blocked: (table: TableAtCells) => TableChangeBlocked | undefined;
	/** `transaction` with the change made to the cells `rect` covers. */
	make: (transaction: Transaction, rect: TableRect) => Transaction;
	/**
	 * The width of each column once the change is made to the cells `rect`
	 * covers, the columns `widths` wide before: `undefined` when the change
	 * leaves every cell's widths as they are.
	 */
	widthsAfter: (widths: readonly number[], rect: TableRect) => readonly number[] | undefined;
}

/** Every change to a table's rows and columns, in the order the menu lists them, and how each is made. */
const RULES = {
	insertRowAbove: {
		blocked: ({ rect: { top, map, table } }) =>
			top === 0 && rowIsHeader(map, table, 0) ? "aboveHeaderRow" : undefined,
		make: (transaction, rect) => addRow(transaction, rect, rect.top),
		// The row's new cells have none.
		widthsAfter: (widths) => widths,
	},
	insertRowBelow: {
		blocked: () => undefined,
		make: (transaction, rect) => addRow(transaction, rect, rect.bottom),
		widthsAfter: (widths) => widths,
	},
	insertColumnLeft: {
		blocked: columnInsertionBlocked,
		make: (transaction, rect) => addColumn(transaction, rect, rect.left),
		widthsAfter: (widths, { left }) => keptAsWide(widths, withColumnBeside(widths, left, left)),
	},
	insertColumnRight: {
		blocked: columnInsertionBlocked,
		make: (transaction, rect) => addColumn(transaction, rect, rect.right),
		widthsAfter: (widths, { right }) =>
			keptAsWide(widths, withColumnBeside(widths, right, right - 1)),
	},
	deleteRow: {
		blocked: rowDeletionBlocked,
		make: deleteRows,
		widthsAfter: () => undefined,
	},
	deleteColumn: {
		blocked: columnDeletionBlocked,
		make: (transaction, rect) => keepingBodyRows(deleteColumns(transaction, rect), rect),
		widthsAfter: (widths, { left, right }) =>
			keptAsWide(widths, [...widths.slice(0, left), ...widths.slice(right)]),
	},
} satisfies Record<string, TableChangeRule>;

/** A change to a table's rows or columns, made where some of its cells are. */
export type TableChange = keyof typeof RULES;

/** Every change to a table's rows and columns, in the order the menu lists them, `RULES`' own. */
export const TABLE_CHANGES = Object.keys(RULES) as readonly TableChange[];

/**
 * Why a change can't be made to a table's rows or columns now:
 *
 * - `suggesting`: the member is suggesting. A column added or deleted as a
 *   suggestion is a suggestion for each of its cells, and settling one leaves
 *   its row a cell longer or shorter than the others; settled as one, it
 *   leaves so a row added in the meantime. So a table's rows and columns, its
 *   rows too, are changed only while editing.
 * - `suggestedRowsAndColumns`: a suggestion waits to add or delete a row or a
 *   cell of the table, as one a member makes with the Tab key while
 *   suggesting, or a bot's. Settled after the table's rows or columns change,
 *   it adds or takes away cells that no longer line up with the rest: undoing
 *   a suggested column after a row is added takes away the column's cells
 *   but the new row's, which leaves that row a cell longer, its words under
 *   the wrong headings; and it may take away the one row or column left.
 * - `aboveHeaderRow`: a row can't go above the header row, which stays first.
 * - `headerRow`: the header row can't be deleted.
 * - `noRoomForColumn`: the table is too narrow for one more column at least
 *   `NARROWEST_SLIDE_TABLE_COLUMN` wide. One whose columns have widths is as
 *   wide as they are drawn; one with no widths, directly in a box, as its box
 *   is inside its padding.
 * - `lastRow`, `lastColumn`: every row, or every column, is in the cells, and
 *   a table keeps at least one of each.
 * - `suggestionInRow`, `suggestionInColumn`: a suggestion waits in a row or
 *   column to delete, which deleting what it holds would lose, as deleting a
 *   box would (`boxDeletionBlocked` in `deck.ts`).
 */
export type TableChangeBlocked =
	| "suggesting"
	| "suggestedRowsAndColumns"
	| "aboveHeaderRow"
	| "headerRow"
	| "noRoomForColumn"
	| "lastRow"
	| "lastColumn"
	| "suggestionInRow"
	| "suggestionInColumn";

/** Why a change can't be made to a table's rows or columns now, as the member is told it. */
export const TABLE_CHANGE_BLOCKED_WORDS: Record<TableChangeBlocked, string> = {
	suggesting: "Switch to Editing to change a table's rows and columns.",
	suggestedRowsAndColumns: "Accept or undo the suggested rows and columns in this table first.",
	aboveHeaderRow: "The header row stays at the top.",
	headerRow: "A table keeps its header row.",
	noRoomForColumn: "The table is too narrow for another column.",
	lastRow: "A table needs at least one row.",
	lastColumn: "A table needs at least one column.",
	suggestionInRow: "Accept or undo the suggestions in this row to delete it.",
	suggestionInColumn: "Accept or undo the suggestions in this column to delete it.",
};

/** Where `TableCells` keeps what was found, which no other module can reach, so none changes it. */
const FOUND = Symbol("found table cells");

/**
 * Cells of one table of a deck, a rectangle of its rows and columns, where a
 * change to the table is made, as they were found in one document by
 * `selectedTableCells` or `whereFollowedTableCellsAre`.
 */
export interface TableCells {
	readonly [FOUND]: {
		/** The document the cells were found in. */
		readonly deck: Node;
		/** The rows and columns they cover, with the table and its map. */
		readonly rect: TableRect;
		/**
		 * Where the cells at two opposite corners of the rectangle start in the
		 * table, which say which rows and columns it covers, though a merged
		 * cell between them reaches past it (`TableMap.rectBetween`).
		 */
		readonly corners: readonly [number, number];
	};
}

/** Table cells followed through anybody's changes (`followTableCells`). */
export interface FollowedTableCells {
	/** The cells at two opposite corners of their rectangle. */
	readonly corners: readonly [FollowedNode, FollowedNode];
	/** Every one of the cells. */
	readonly cells: readonly FollowedNode[];
}

/**
 * The cells the selection is in: the selected cells, or the cell holding the
 * head of a text selection, the caret or words selected. Words selected
 * across cells are no selection of cells, as the rectangle between their
 * ends can hold cells they don't, and leave out cells they do. `undefined`
 * when the selection's head isn't in a table's cell.
 */
export function selectedTableCells(state: EditorState): TableCells | undefined {
	const { selection, doc } = state;
	const selectsCells = selection instanceof CellSelection;
	const headCell = selectsCells ? selection.$headCell : cellAround(selection.$head);
	const anchorCell = selectsCells ? selection.$anchorCell : headCell;
	if (!headCell || !anchorCell) return undefined;
	const tableStart = headCell.start(-1);
	const table = headCell.node(-1);
	const map = TableMap.get(table);
	const corners = [anchorCell.pos - tableStart, headCell.pos - tableStart] as const;
	return tableCells(doc, { ...map.rectBetween(...corners), map, table, tableStart }, corners);
}

/** Whether `selection` is of words running from a table's cell into another cell, or out of the table. */
export function selectsWordsAcrossCells(selection: Selection): boolean {
	if (selection instanceof CellSelection) return false;
	return cellAround(selection.$from)?.pos !== cellAround(selection.$to)?.pos;
}

/**
 * `cells`, to follow (see `followNode`) through anybody's changes:
 * `undefined` when they weren't found in `state`'s document, or one of them
 * can't be followed.
 */
export function followTableCells(
	state: EditorState,
	cells: TableCells,
): FollowedTableCells | undefined {
	const { deck, rect, corners } = cells[FOUND];
	if (deck !== state.doc) return undefined;
	const follow = (offset: number) => followNode(state, rect.tableStart + offset);
	const [one, other] = corners.map(follow);
	const each = rect.map.cellsInRect(rect).map(follow);
	if (!one || !other || !each.every((cell) => cell !== undefined)) return undefined;
	return { corners: [one, other], cells: each };
}

/**
 * Where the cells `followed` (`followTableCells`) are in `deck`: `undefined`
 * once one of them is gone, or they are no longer all the cells of the
 * rectangle between their corners in one table, as when a row is added
 * between them.
 */
export function whereFollowedTableCellsAre(
	deck: Node,
	followed: FollowedTableCells,
): TableCells | undefined {
	const where = (cell: FollowedNode) => whereFollowedCellIs(deck, cell);
	const [one, other] = followed.corners.map(where);
	const cells = followed.cells.map(where);
	if (!one || !other || !cells.every((cell) => cell !== undefined)) return undefined;
	const tableStart = one.start(-1);
	if (![other, ...cells].every((cell) => cell.start(-1) === tableStart)) return undefined;
	const table = one.node(-1);
	const map = TableMap.get(table);
	const corners = [one.pos - tableStart, other.pos - tableStart] as const;
	// Cells overlapping, as concurrent changes may leave them, can leave one with no place on the grid.
	if (!corners.every((corner) => map.map.includes(corner))) return undefined;
	const rect = map.rectBetween(...corners);
	const inRect = map.cellsInRect(rect);
	const offsets = new Set(cells.map((cell) => cell.pos - tableStart));
	const sameCells = inRect.length === offsets.size && inRect.every((cell) => offsets.has(cell));
	return sameCells ? tableCells(deck, { ...rect, map, table, tableStart }, corners) : undefined;
}

/**
 * Each change to the rows and columns of the table `cells` are in, made
 * where they are, in the order the menu lists them, with why it can't be
 * made now, or `undefined` for one that can. `undefined` when `cells` weren't
 * found in `state`'s document.
 */
export function tableChangesAt(
	state: EditorState,
	cells: TableCells,
): readonly { change: TableChange; blocked: TableChangeBlocked | undefined }[] | undefined {
	const table = tableAt(state, cells);
	if (!table) return undefined;
	return TABLE_CHANGES.map((change) => ({ change, blocked: changeBlocked(table, change) }));
}

/**
 * Makes `change` to the table `cells` are in, where they are, keeping its
 * header row a header row and its width, if its columns have widths.
 * `undefined` when `cells` weren't found in `state`'s document, or when
 * `tableChangesAt` says why the change can't be made.
 */
export function changeTable(
	state: EditorState,
	cells: TableCells,
	change: TableChange,
): Transaction | undefined {
	const table = tableAt(state, cells);
	if (!table || changeBlocked(table, change)) return undefined;
	const { rect, widths } = table;
	const rule: TableChangeRule = RULES[change];
	const tablePos = rect.tableStart - 1;
	const changed = rule.make(state.tr, rect);
	const headed = rowIsHeader(rect.map, rect.table, 0) ? keepHeaderRow(changed, tablePos) : changed;
	const widthsAfter = widths && rule.widthsAfter(widths, rect);
	return widthsAfter ? withColumnWidths(headed, tablePos, widthsAfter) : headed;
}

const tableCells = (
	deck: Node,
	rect: TableRect,
	corners: readonly [number, number],
): TableCells => ({ [FOUND]: { deck, rect, corners } });

/** Where the cell `followed` starts in `deck`, resolved: `undefined` once it is gone, or no cell starts there. */
function whereFollowedCellIs(deck: Node, followed: FollowedNode): ResolvedPos | undefined {
	const pos = whereFollowedNodeIs(deck, followed);
	if (pos === undefined) return undefined;
	const role: unknown = deck.nodeAt(pos)?.type.spec.tableRole;
	return role === "cell" || role === "header_cell" ? deck.resolve(pos) : undefined;
}

/**
 * The cells a change is checked against and made where, with what every
 * change needs of their table, read once.
 */
interface TableAtCells {
	readonly rect: TableRect;
	/** The width of each column, when every column has one. */
	readonly widths: readonly number[] | undefined;
	/** How wide the table's columns can be drawn in all, in pixels: `undefined` when that isn't known. */
	readonly room: number | undefined;
	/** Why no change can be made to the table now, if none can. */
	readonly everyChangeBlocked: TableChangeBlocked | undefined;
}

/** The table `cells` are in, as `state` has it: `undefined` when `cells` weren't found in `state`'s document. */
function tableAt(state: EditorState, cells: TableCells): TableAtCells | undefined {
	const { deck, rect } = cells[FOUND];
	if (deck !== state.doc) return undefined;
	const widths = columnWidthsOf(rect.table);
	return {
		rect,
		widths,
		room: widths ? sumOf(drawnWidths(widths)) : widthInsideBoxHolding(deck, rect.tableStart),
		everyChangeBlocked: everyChangeBlocked(state, rect.table),
	};
}

function everyChangeBlocked(state: EditorState, table: Node): TableChangeBlocked | undefined {
	if (isSuggestChangesEnabled(state)) return "suggesting";
	const suggested = table.children.some(
		(row) => isSuggestedRowOrCell(row) || row.children.some(isSuggestedRowOrCell),
	);
	return suggested ? "suggestedRowsAndColumns" : undefined;
}

/** Whether a suggestion waits to add `node`, a row or a cell, or to delete it. */
const isSuggestedRowOrCell = (node: Node) =>
	node.marks.some(
		({ type }) => type.name === SUGGESTED_INSERTION || type.name === SUGGESTED_DELETION,
	);

/**
 * How wide the inside of the box holding the table starting at `tableStart`
 * in `deck` is, which a table with no widths fills: its frame less its
 * padding either side. `undefined` for a table anywhere but directly in a box.
 */
function widthInsideBoxHolding(deck: Node, tableStart: number): number | undefined {
	const holder = deck.resolve(tableStart - 1).parent;
	if (holder.type.name !== SLIDE_BOX) return undefined;
	const { frame, padding } = boxAttributesOf(holder);
	return frame.width - padding.left - padding.right;
}

/** Why `change` can't be made now where the cells of `table` are, if it can't. */
function changeBlocked(table: TableAtCells, change: TableChange): TableChangeBlocked | undefined {
	const rule: TableChangeRule = RULES[change];
	return table.everyChangeBlocked ?? rule.blocked(table);
}

function columnInsertionBlocked({ rect, room }: TableAtCells): TableChangeBlocked | undefined {
	if (room === undefined) return undefined;
	const narrowestAfter = (rect.map.width + 1) * NARROWEST_SLIDE_TABLE_COLUMN;
	return narrowestAfter > room ? "noRoomForColumn" : undefined;
}

function rowDeletionBlocked({
	rect: { top, bottom, map, table },
}: TableAtCells): TableChangeBlocked | undefined {
	if (top === 0 && bottom === map.height) return "lastRow";
	if (top === 0 && rowIsHeader(map, table, 0)) return "headerRow";
	return table.children.slice(top, bottom).some(holdsSuggestion) ? "suggestionInRow" : undefined;
}

function columnDeletionBlocked({
	rect: { left, right, map, table },
}: TableAtCells): TableChangeBlocked | undefined {
	if (left === 0 && right === map.width) return "lastColumn";
	const deleted = map.cellsInRect({ left, right, top: 0, bottom: map.height });
	return deleted.some((pos) => holdsSuggestionAt(table, pos)) ? "suggestionInColumn" : undefined;
}

/** Whether a suggestion waits in the node at `pos` in `table`. */
const holdsSuggestionAt = (table: Node, pos: number) => {
	const cell = table.nodeAt(pos);
	return cell !== null && holdsSuggestion(cell);
};

/** `transaction` with the rows `rect` covers deleted, as prosemirror-tables' `deleteRow` deletes them. */
function deleteRows(transaction: Transaction, rect: TableRect): Transaction {
	for (let row = rect.bottom - 1, now = rect; row >= rect.top; row--) {
		removeRow(transaction, now, row);
		now = tableNow(transaction, rect);
	}
	return transaction;
}

/** `transaction` with the columns `rect` covers deleted, as prosemirror-tables' `deleteColumn` deletes them. */
function deleteColumns(transaction: Transaction, rect: TableRect): Transaction {
	for (let column = rect.right - 1, now = rect; column >= rect.left; column--) {
		removeColumn(transaction, now, column);
		now = tableNow(transaction, rect);
	}
	return transaction;
}

/** `rect`, its table as `transaction` has made it so far, which starts where it did. */
function tableNow(transaction: Transaction, rect: TableRect): TableRect {
	const table = transaction.doc.nodeAt(rect.tableStart - 1);
	return table ? { ...rect, table, map: TableMap.get(table) } : rect;
}

/**
 * `transaction`, which deleted columns of the table `before` covers, with
 * each row that had a plain cell before, and has header cells alone after,
 * given plain cells for its own header cells.
 */
function keepingBodyRows(transaction: Transaction, before: TableRect): Transaction {
	const hadPlainCell = before.table.children.map(
		(_, row) => !rowIsHeader(before.map, before.table, row),
	);
	const table = transaction.doc.nodeAt(before.tableStart - 1);
	if (!table) return transaction;
	const map = TableMap.get(table);
	const { cell: plain, header_cell: header } = tableNodeTypes(table.type.schema);
	table.forEach((row, rowOffset, index) => {
		if (!hadPlainCell[index] || !rowIsHeader(map, table, index)) return;
		// Past the row's own start.
		const firstCell = before.tableStart + rowOffset + 1;
		row.forEach((cell, offset) => {
			if (cell.type === header) transaction.setNodeMarkup(firstCell + offset, plain, cell.attrs);
		});
	});
	return transaction;
}

/**
 * `transaction` with each cell of the first row of the table starting at
 * `tablePos` a header cell. A column added at either side of a table whose
 * columns are all header cells, as one with its header row alone is, is
 * added as plain cells (`addColumn`), its cell in the header row too.
 */
function keepHeaderRow(transaction: Transaction, tablePos: number): Transaction {
	const firstRow = transaction.doc.nodeAt(tablePos)?.firstChild;
	if (!firstRow) return transaction;
	const header = tableNodeTypes(transaction.doc.type.schema).header_cell;
	// Past the table's own start and its first row's.
	const firstCell = tablePos + 2;
	firstRow.forEach((cell, offset) => {
		if (cell.type !== header) transaction.setNodeMarkup(firstCell + offset, header, cell.attrs);
	});
	return transaction;
}

/**
 * The width of each column of `table`, in pixels, as its first row gives
 * them: `undefined` unless every column has one.
 */
function columnWidthsOf(table: Node): number[] | undefined {
	const widths: unknown[] = [];
	table.firstChild?.forEach((cell) => {
		const colwidth: unknown = cell.attrs.colwidth;
		for (let index = 0; index < Number(cell.attrs.colspan); index++) {
			widths.push(Array.isArray(colwidth) ? colwidth[index] : undefined);
		}
	});
	const everyColumn = widths.length === TableMap.get(table).width;
	return everyColumn && widths.every(isWidth) ? widths : undefined;
}

const isWidth = (width: unknown): width is number => typeof width === "number" && width > 0;

/** How wide each of the columns `widths` wide is drawn: none narrower than the narrowest. */
const drawnWidths = (widths: readonly number[]) =>
	widths.map((width) => Math.max(width, NARROWEST_SLIDE_TABLE_COLUMN));

/** `widths` with a column added at `at`, as wide as the one at `beside`. */
const withColumnBeside = (widths: readonly number[], at: number, beside: number) => [
	...widths.slice(0, at),
	widths[beside] ?? NARROWEST_SLIDE_TABLE_COLUMN,
	...widths.slice(at),
];

const sumOf = (numbers: readonly number[]) => numbers.reduce((sum, number) => sum + number, 0);

/**
 * `after`, a table's column widths once a column is added or deleted, made
 * to add up to the width the table is drawn with its columns `before` wide.
 */
const keptAsWide = (before: readonly number[], after: readonly number[]) =>
	scaledTo(drawnWidths(after), sumOf(drawnWidths(before)));

/**
 * `widths` each made as much wider or narrower as makes them add up to
 * `total`, but for those that would be narrower than the narrowest, which
 * are made that wide, the others sharing what is left. Each is a whole
 * number of pixels: where each column ends is rounded, so the rounding adds
 * nothing up. With too little room for them all, each is the narrowest.
 */
function scaledTo(widths: readonly number[], total: number): number[] {
	const exact = filling(widths, total);
	let end = 0;
	let roundedEnd = 0;
	return exact.map((width) => {
		const start = roundedEnd;
		end += width;
		roundedEnd = Math.round(end);
		return roundedEnd - start;
	});
}

/**
 * `widths` scaled to add up to `total`, the narrowest of them that would be
 * narrower than `NARROWEST_SLIDE_TABLE_COLUMN` made that wide, and the rest
 * scaled to fill what is left.
 */
function filling(widths: readonly number[], total: number): number[] {
	const narrowest = NARROWEST_SLIDE_TABLE_COLUMN;
	const ascending = [...widths].sort((one, other) => one - other);
	let unpinned = sumOf(widths);
	for (const [pinned, width] of ascending.entries()) {
		// Scaling makes a narrower column narrower still, so the narrowest are the ones pinned.
		const scale = (total - pinned * narrowest) / unpinned;
		if (width * scale >= narrowest) {
			return widths.map((each) => (each < width ? narrowest : each * scale));
		}
		unpinned -= width;
	}
	return widths.map(() => narrowest);
}

/** `transaction` with each cell of the table starting at `tablePos` given the widths of its columns among `widths`. */
function withColumnWidths(
	transaction: Transaction,
	tablePos: number,
	widths: readonly number[],
): Transaction {
	const table = transaction.doc.nodeAt(tablePos);
	if (!table) return transaction;
	const map = TableMap.get(table);
	const tableStart = tablePos + 1;
	const seen = new Set<number>();
	// The grid, row by row: a cell is first met at its top left corner, which gives its first column.
	map.map.forEach((pos, index) => {
		if (seen.has(pos)) return;
		seen.add(pos);
		const cell = table.nodeAt(pos);
		const column = index % map.width;
		const colwidth = widths.slice(column, column + Number(cell?.attrs.colspan ?? 1));
		if (cell && !sameWidths(cell.attrs.colwidth, colwidth)) {
			transaction.setNodeAttribute(tableStart + pos, "colwidth", colwidth);
		}
	});
	return transaction;
}

const sameWidths = (given: unknown, widths: readonly number[]) =>
	Array.isArray(given) &&
	given.length === widths.length &&
	given.every((width, index) => width === widths[index]);
