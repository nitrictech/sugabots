import { deckFromHtml } from "@sugabots/contracts/deck-html";
import { LIVE_DOCUMENT_CONTENT } from "@sugabots/contracts/live-document";
import { liveDocumentSchema } from "@sugabots/contracts/live-document-text";
import { bodyOf } from "@sugabots/contracts/live-slides";
import type { Editor } from "@tiptap/core";
import type { Node } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";
import { TableMap } from "@tiptap/pm/tables";
import { prosemirrorToYXmlFragment, yXmlFragmentToProsemirrorJSON } from "@tiptap/y-tiptap";
import { describe, expect, it } from "vitest";
import {
	applyUpdate,
	Doc,
	encodeStateAsUpdate,
	equalSnapshots,
	snapshot,
	XmlElement,
	type XmlFragment,
} from "yjs";
import { removeTablesWithoutCellsWhileEditing } from "@/screens/live-editor.tsx";
import { editorOf, twoMembersIn } from "./deck.test-support.ts";
import { changeTable, selectedTableCells, type TableChange } from "./deck-table.ts";

/** Reads a deck's HTML inert, as the app does. */
const readHtml = new DOMParser();

/** A table's HTML: a row of `th` cells for `header`, if given, over a row of `td` cells for each of `rows`. */
function tableHtml({ header, rows }: { header?: readonly string[]; rows: readonly string[][] }) {
	const row = (tag: "th" | "td", words: readonly string[]) =>
		`<tr>${words.map((word) => `<${tag}><p>${word}</p></${tag}>`).join("")}</tr>`;
	const headerRow = header ? row("th", header) : "";
	return `<table><tbody>${headerRow}${rows.map((words) => row("td", words)).join("")}</tbody></table>`;
}

/** A slide of the table layout, titled Risks, whose table box holds `boxHtml`. */
const tableSlide = (boxHtml: string) =>
	`<section data-slide data-layout="table"><div data-slide-body><div data-slide-box data-role="title"><h2>Risks</h2></div><div data-slide-box data-role="table">${boxHtml}</div></div></section>`;

/** Two rows and no header row, as a table from a PowerPoint file may have. */
const HEADERLESS = tableHtml({
	rows: [
		["Holiday slowdown", "Kim"],
		["Pricing review", "Sam"],
	],
});

const HEADED = tableHtml({ header: ["Risk", "Owner"], rows: [["Holiday slowdown", "Kim"]] });

const THREE_ROWS = tableHtml({
	rows: [
		["Holiday slowdown", "Kim"],
		["Pricing review", "Sam"],
		["Hiring freeze", "Lee"],
	],
});

/**
 * Readies a member's document as their tab does joining a deck's live
 * document, when the server lets them change the deck, or only read it.
 */
const joiningAs = (scope: "read-write" | "readonly") => (document: Doc) =>
	removeTablesWithoutCellsWhileEditing({ document, authorizedScope: scope }, "slides");

/**
 * A deck's live document as the server keeps it: `deck`, in its HTML, then
 * changed by `breaking`, as editors without this repair, or newer ones, may
 * have left it.
 */
function storedDeck(deck: string, breaking: (content: XmlFragment) => void): Doc {
	const stored = new Doc();
	const content = stored.getXmlFragment(LIVE_DOCUMENT_CONTENT);
	prosemirrorToYXmlFragment(deckFromHtml(deck, readHtml), content);
	breaking(content);
	return stored;
}

/**
 * Lee opening a deck whose live document the server keeps as `stored`, in a
 * tab readied by `joining`, their editor on it before any of it arrives, as
 * the app's is.
 */
function opening(stored: Doc, joining: (document: Doc) => void) {
	const document = new Doc();
	joining(document);
	const editor = editorOf(document, "Lee");
	applyUpdate(document, encodeStateAsUpdate(stored), "sync");
	return { editor, document };
}

/** Whether `document` holds exactly what `stored` does: what came from it, and nothing written since. */
const holdsOnly = (document: Doc, stored: Doc) =>
	equalSnapshots(snapshot(document), snapshot(stored));

/** The tables `content` holds, in the order they come. */
function tablesIn(content: XmlFragment): XmlElement[] {
	const walker = content.createTreeWalker((node) => node instanceof XmlElement);
	return [...walker].filter(
		(node): node is XmlElement => node instanceof XmlElement && node.nodeName === "table",
	);
}

/** Deletes every row of `table`. */
const deleteRows = (table: XmlElement | undefined) => table?.delete(0, table.length);

/** The first table of `deck` and where it starts. */
function firstTable(deck: Node): { node: Node; pos: number } {
	let found: { node: Node; pos: number } | undefined;
	deck.descendants((node, pos) => {
		if (!found && node.type.name === "table") found = { node, pos };
		return !found;
	});
	if (!found) throw new Error("No table");
	return found;
}

/** Puts `editor`'s caret in the cell at `row` and `column` of its first table. */
function caretIn(editor: Editor, [row, column]: readonly [row: number, column: number]) {
	const { node, pos } = firstTable(editor.state.doc);
	const map = TableMap.get(node);
	const cell = map.map[row * map.width + column];
	if (cell === undefined) throw new Error(`No cell ${row}, ${column}`);
	const inCell = editor.state.doc.resolve(pos + 1 + cell + 1);
	editor.view.dispatch(editor.state.tr.setSelection(TextSelection.near(inCell)));
}

/** Makes `change` to `editor`'s first table where its caret is, failing the test if it is refused. */
function make(editor: Editor, change: TableChange) {
	const cells = selectedTableCells(editor.state);
	const changing = cells && changeTable(editor.state, cells, change);
	if (!changing) throw new Error(`No ${change}`);
	editor.view.dispatch(changing);
}

/** Each box of the first slide of `deck`, by the names of its blocks. */
const boxesOf = (deck: Node) =>
	bodyOf(deck.child(0)).children.map((box) => box.children.map((block) => block.type.name));

/** The words of each cell of each row of the first table of `deck`. */
const rowsOf = (deck: Node) =>
	firstTable(deck).node.children.map((row) => row.children.map((cell) => cell.textContent));

/** The deck `document` holds, as the shared document gives it to anyone who opens it. */
const sharedDeck = (document: Doc) =>
	liveDocumentSchema("slides").nodeFromJSON(
		yXmlFragmentToProsemirrorJSON(document.getXmlFragment(LIVE_DOCUMENT_CONTENT)),
	);

/** Types `words` at the start of the first slide's title. */
function typeInTitle(editor: Editor, words: string) {
	// Past the slide's, its body's, the title box's and the heading's own starts.
	const titleStart = 4;
	editor.view.dispatch(editor.state.tr.insertText(words, titleStart));
}

describe("a table members leave with no rows or no columns between them", () => {
	it.each([
		["rows", "deleteRow", HEADERLESS, [0, 0], [1, 0]],
		["columns", "deleteColumn", HEADED, [1, 0], [1, 1]],
	] as const)(
		"is removed with its box when each deletes different %s at once, for everyone, who go on editing",
		(_, change, table, kimsCell, samsCell) => {
			const { kim, sam, kims, apart } = twoMembersIn(tableSlide(table), joiningAs("read-write"));
			caretIn(kim, kimsCell);
			caretIn(sam, samsCell);

			apart(() => {
				make(kim, change);
				make(sam, change);
			});

			const lee = opening(kims, joiningAs("read-write")).editor;
			for (const editor of [kim, sam, lee]) {
				expect(editor.isEditable).toBe(true);
				expect(boxesOf(editor.state.doc)).toEqual([["heading"]]);
			}
			expect(sharedDeck(kims).toJSON()).toEqual(kim.state.doc.toJSON());
			expect(sam.state.doc.toJSON()).toEqual(kim.state.doc.toJSON());
			typeInTitle(sam, "Open ");
			expect(kim.state.doc.child(0).textContent).toContain("Open Risks");
		},
	);

	it("is removed with its box when one deletes two rows, one after the other, and the other the last, their changes arriving separately", () => {
		const { kim, sam, apart } = twoMembersIn(tableSlide(THREE_ROWS), joiningAs("read-write"));

		apart(() => {
			caretIn(kim, [0, 0]);
			make(kim, "deleteRow");
			caretIn(kim, [0, 0]);
			make(kim, "deleteRow");
			caretIn(sam, [2, 0]);
			make(sam, "deleteRow");
		}, "separately");

		for (const editor of [kim, sam]) {
			expect(editor.isEditable).toBe(true);
			expect(boxesOf(editor.state.doc)).toEqual([["heading"]]);
		}
	});

	it("is removed alone when its box holds more than the table", () => {
		const { kim, sam, apart } = twoMembersIn(
			tableSlide(`<p>Reviewed weekly</p>${HEADERLESS}`),
			joiningAs("read-write"),
		);
		caretIn(kim, [0, 0]);
		caretIn(sam, [1, 0]);

		apart(() => {
			make(kim, "deleteRow");
			make(sam, "deleteRow");
		});

		for (const editor of [kim, sam]) {
			expect(editor.isEditable).toBe(true);
			expect(boxesOf(editor.state.doc)).toEqual([["heading"], ["paragraph"]]);
		}
		expect(kim.state.doc.child(0).textContent).toContain("Reviewed weekly");
	});
});

describe("a deck kept with a table with no rows, as a member opens it", () => {
	const kept = () =>
		storedDeck(tableSlide(HEADERLESS), (content) => deleteRows(tablesIn(content)[0]));

	it("loses the table, with its box, for a member who may change the deck, who goes on editing", () => {
		const { editor, document } = opening(kept(), joiningAs("read-write"));

		expect(editor.isEditable).toBe(true);
		expect(boxesOf(editor.state.doc)).toEqual([["heading"]]);
		expect(boxesOf(sharedDeck(document))).toEqual([["heading"]]);
	});

	it("is left as kept for a member who may only read it, whose editor stops", () => {
		const stored = kept();

		const { editor, document } = opening(stored, joiningAs("readonly"));

		expect(holdsOnly(document, stored)).toBe(true);
		expect(editor.isEditable).toBe(false);
	});
});

describe("a deck holding a table this version can't hold, as a member who may change it opens it", () => {
	it.each([
		[
			"a row it doesn't know",
			tableSlide(HEADERLESS),
			(content: XmlFragment) => {
				const [table] = tablesIn(content);
				deleteRows(table);
				const chartRow = new XmlElement("chartRow");
				chartRow.setAttribute("series", "Quarterly revenue");
				table?.insert(0, [chartRow]);
			},
		],
		[
			"no rows, as all its last slide holds",
			tableSlide(HEADED) + tableSlide(HEADERLESS),
			(content: XmlFragment) => {
				const last = content.get(content.length - 1);
				if (!(last instanceof XmlElement)) throw new Error("No last slide");
				last.delete(0, last.length);
				last.insert(0, [new XmlElement("table")]);
			},
		],
		[
			"no rows, in another table's cell",
			tableSlide(`<table><tbody><tr><td><p>Owners</p>${HEADERLESS}</td></tr></tbody></table>`),
			(content: XmlFragment) => deleteRows(tablesIn(content)[1]),
		],
	])("is left as kept when the table holds %s, and the editor stops", (_, deck, breaking) => {
		const stored = storedDeck(deck, breaking);

		const { editor, document } = opening(stored, joiningAs("read-write"));

		expect(holdsOnly(document, stored)).toBe(true);
		expect(editor.isEditable).toBe(false);
	});
});

describe("a table members change at once", () => {
	it("is kept, one deleting a column and the other a row, when they leave it a row and a column", () => {
		const { kim, sam, apart } = twoMembersIn(tableSlide(THREE_ROWS), joiningAs("read-write"));
		caretIn(kim, [0, 0]);
		caretIn(sam, [2, 0]);

		apart(() => {
			make(kim, "deleteColumn");
			make(sam, "deleteRow");
		});

		for (const editor of [kim, sam]) {
			expect(editor.isEditable).toBe(true);
			expect(rowsOf(editor.state.doc)).toEqual([["Kim"], ["Sam"]]);
		}
	});
});
