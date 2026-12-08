import { LIVE_DOCUMENT_CONTENT } from "@sugabots/contracts/live-document";
import { liveDocumentSchema } from "@sugabots/contracts/live-document-text";
import { SLIDE, SLIDE_BODY, SLIDE_BOX } from "@sugabots/contracts/live-slides";
import { tableNodeTypes } from "@tiptap/pm/tables";
import { type Doc, type Transaction, XmlElement, XmlFragment } from "yjs";

/*
 * A table on a slide that members, changing it at once, left with no rows
 * or no columns: each deleted rows, or columns, that left the table some on
 * their own screen, but together they deleted them all. A table with no rows
 * is one a deck's schema can't hold, so every editor on the deck would stop,
 * and so would every editor that opened it later; one whose rows hold no
 * cells is drawn as nothing.
 *
 * So the editor of each member who may change the deck removes such a table
 * before the editor shows it, together with the box holding it when the box
 * holds nothing else, as a box can't be empty. Every editor removes the same
 * table and adds nothing, so they agree on what is left. It acts on each
 * change as it arrives, not on what the changes made at once come to: a
 * table one change leaves without cells is removed even when a change that
 * arrives after it would have given the table a row, which goes with it.
 *
 * It removes only a table that is one of the blocks of a box on a slide: the
 * deck holds slides, a slide its body, the body boxes, and a box the table.
 * That is where the editor puts a table, and there removing the table, or
 * its box, always leaves what held it as the schema allows, as a slide's body
 * may hold no boxes. The schema lets a table stand wherever a block can, but
 * elsewhere that may not hold: a table that is all a quote or a cell holds
 * can't go without it, and a cell can't go without leaving its table's rows
 * uneven. So a table anywhere else is left alone, as is one holding anything
 * but rows this schema knows, which may be a newer editor's. The editor
 * reports either as content it can't show (`onContentError` in
 * `live-editor.tsx`).
 */

const { table: TABLE, row: ROW } = tableNodeTypes(liveDocumentSchema("slides"));

/** The nodes holding a table on a slide, from the box holding it up to the slide, which the deck holds. */
const HOLDERS_ON_A_SLIDE = [SLIDE_BOX, SLIDE_BODY, SLIDE] as const;

/** The origin of the removals, which no member's undo takes back. */
const TABLES_WITHOUT_CELLS_REMOVED = Symbol("tablesWithoutCellsRemoved");

/**
 * From now on, while `mayChange` says this member may change the deck,
 * removes from `document`, a deck's live document, each table on a slide a
 * change leaves with no rows or with no cells in its rows, with its box when
 * the table is all the box holds.
 *
 * Call it on a new document, before an editor joins it. Yjs tells a
 * document's observers of a change in the order they were added, so the
 * editor's sync layer reads each change only after this has made its
 * removals, and never meets a table its schema can't hold, which would stop
 * it. Removing a table before any observer is told, as the change arrives,
 * would leave the sync layer told of changes to nothing, which it takes as
 * a request to show an earlier version of the document.
 */
export function removeTablesWithoutCells(document: Doc, mayChange: () => boolean): void {
	const deck = document.getXmlFragment(LIVE_DOCUMENT_CONTENT);
	deck.observeDeep((_events, transaction) => {
		if (!mayChange()) return;
		const emptied = [...tablesChangedIn(transaction)].filter(
			(table) => isOnSlideOf(deck, table) && holdsNoCells(table),
		);
		if (emptied.length === 0) return;
		document.transact(() => {
			for (const table of emptied) removeWithBoxLeftEmpty(table);
		}, TABLES_WITHOUT_CELLS_REMOVED);
	});
}

/**
 * The tables whose rows, or the cells of whose rows, `transaction` changed,
 * or which it added. Yjs counts as changed only what was there before the
 * transaction, so content it added, as a whole deck arriving when a member
 * opens it, is found inside what holds that content.
 */
function tablesChangedIn(transaction: Transaction): Set<XmlElement> {
	const tables = new Set<XmlElement>();
	for (const changed of transaction.changed.keys()) {
		if (!(changed instanceof XmlFragment)) continue;
		const holder = changed.parent;
		if (isElementOf(changed, ROW.name) && isElementOf(holder, TABLE.name)) tables.add(holder);
		if (isElementOf(changed, TABLE.name)) tables.add(changed);
		for (const table of changed.createTreeWalker((node) => isElementOf(node, TABLE.name))) {
			if (table instanceof XmlElement) tables.add(table);
		}
	}
	return tables;
}

const isElementOf = (type: unknown, nodeName: string): type is XmlElement =>
	type instanceof XmlElement && type.nodeName === nodeName;

/** Whether `table` is one of the blocks of a box on a slide of `deck`. */
function isOnSlideOf(deck: XmlFragment, table: XmlElement): boolean {
	let holder = table.parent;
	for (const nodeName of HOLDERS_ON_A_SLIDE) {
		if (!isElementOf(holder, nodeName)) return false;
		holder = holder.parent;
	}
	return holder === deck;
}

/**
 * Whether `table` holds no rows, or only rows holding nothing: a row of this
 * schema holds only cells, so one holding anything is not this case.
 */
const holdsNoCells = (table: XmlElement) =>
	table.toArray().every((row) => isElementOf(row, ROW.name) && row.length === 0);

/**
 * Deletes `table` from the box holding it, or, when it is all the box holds,
 * the box from the slide's body, as a box can't be empty. Nothing, when
 * `table` is already gone.
 */
function removeWithBoxLeftEmpty(table: XmlElement): void {
	const box = table.parent;
	const body = box?.parent;
	if (!(box instanceof XmlElement && body instanceof XmlElement)) return;
	const index = box.toArray().indexOf(table);
	if (index < 0) return;
	if (box.length > 1) box.delete(index, 1);
	else body.delete(body.toArray().indexOf(box), 1);
}
