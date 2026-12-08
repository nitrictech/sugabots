import { enableSuggestChanges } from "@handlewithcare/prosemirror-suggest-changes";
import type { Editor } from "@tiptap/core";
import type { Node } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";
import { CellSelection, TableMap } from "@tiptap/pm/tables";
import { describe, expect, it } from "vitest";
import { twoMembersIn } from "./deck.test-support.ts";
import { addSlide, type SlideIndex } from "./deck.ts";
import {
	changeTable,
	followTableCells,
	selectedTableCells,
	TABLE_CHANGES,
	type TableCells,
	type TableChange,
	tableChangesAt,
	whereFollowedTableCellsAre,
} from "./deck-table.ts";
import { pendingSuggestions, settlingSuggestion } from "./suggestions.ts";

/** A table's HTML: `header` its header row's words, if it has one, over `rows`, each column `widths` wide, if given. */
function tableHtml({
	header,
	rows,
	widths,
}: {
	header?: readonly string[];
	rows: readonly (readonly string[])[];
	widths?: readonly number[];
}) {
	const cell = (tag: "th" | "td", words: string, column: number) => {
		const width = widths?.[column];
		return `<${tag}${width === undefined ? "" : ` colwidth="${width}"`}><p>${words}</p></${tag}>`;
	};
	const row = (tag: "th" | "td", words: readonly string[]) =>
		`<tr>${words.map((word, column) => cell(tag, word, column)).join("")}</tr>`;
	const headerRow = header ? row("th", header) : "";
	return `<table><tbody>${headerRow}${rows.map((words) => row("td", words)).join("")}</tbody></table>`;
}

/** A slide of the table layout, titled `title`, holding the table `table` in a box drawn with `boxStyle`, if given, in its HTML. */
const tableSlide = (title: string, table: string, boxStyle?: string) =>
	`<section data-slide data-layout="table"><div data-slide-body><div data-slide-box data-role="title"><h2>${title}</h2></div><div data-slide-box data-role="table"${boxStyle ? ` style="${boxStyle}"` : ""}>${table}</div></div></section>`;

const RISKS = {
	header: ["Risk", "Owner", "Due"],
	rows: [
		["Holiday slowdown", "Kim", "Dec"],
		["Pricing review", "Sam", "Jan"],
	],
} as const;

/** The risks from a PowerPoint file, its columns given widths. */
const SIZED_RISKS = { ...RISKS, widths: [100, 200, 300] } as const;

/** The first table of `deck`, which it must have, and where it starts. */
function firstTable(deck: Node): { node: Node; pos: number } {
	let found: { node: Node; pos: number } | undefined;
	deck.descendants((node, pos) => {
		if (!found && node.type.name === "table") found = { node, pos };
		return !found;
	});
	if (!found) throw new Error("No table");
	return found;
}

/** Each row of the deck's first table, each cell as `th` or `td` and its words. */
const rowsOf = (deck: Node) =>
	firstTable(deck).node.children.map((row) =>
		row.children.map(
			(cell) => `${cell.type.name === "tableHeader" ? "th" : "td"} ${cell.textContent}`,
		),
	);

/** The widths of each cell of each row of the deck's first table, `null` where a cell has none. */
const widthsOf = (deck: Node) =>
	firstTable(deck).node.children.map((row) =>
		row.children.map((cell) => (cell.attrs.colwidth as number[] | null) ?? null),
	);

/** Where the cell at `row` and `column` of the deck's first table starts. */
function cellStart(deck: Node, row: number, column: number): number {
	const { node, pos } = firstTable(deck);
	const map = TableMap.get(node);
	const cell = map.map[row * map.width + column];
	if (cell === undefined) throw new Error(`No cell ${row}, ${column}`);
	return pos + 1 + cell;
}

/** Where the words of the cell at `row` and `column` of the deck's first table start. */
const wordsStart = (deck: Node, row: number, column: number) => cellStart(deck, row, column) + 2;

/** Puts `editor`'s caret in the cell at `row` and `column` of its first table. */
function caretIn(editor: Editor, row: number, column: number) {
	const { doc } = editor.state;
	const inCell = doc.resolve(cellStart(doc, row, column) + 1);
	editor.view.dispatch(editor.state.tr.setSelection(TextSelection.near(inCell)));
}

/** Selects the cells of `editor`'s first table from `[row, column]` to `[row, column]`. */
function selectCells(editor: Editor, from: [number, number], to: [number, number]) {
	const { doc } = editor.state;
	const [anchor, head] = [cellStart(doc, ...from), cellStart(doc, ...to)];
	editor.view.dispatch(editor.state.tr.setSelection(CellSelection.create(doc, anchor, head)));
}

/** The cells `editor`'s selection is in, which it must be in. */
function selectedIn(editor: Editor): TableCells {
	const cells = selectedTableCells(editor.state);
	if (!cells) throw new Error("The selection isn't in a table's cells");
	return cells;
}

/** Makes `change` to `editor`'s table where its selection is, failing the test if it is refused. */
function make(editor: Editor, change: TableChange) {
	const changing = changeTable(editor.state, selectedIn(editor), change);
	if (!changing) throw new Error(`No ${change}`);
	editor.view.dispatch(changing);
}

/** Why each change can't be made to `editor`'s table where its selection is, by change. */
function blockedIn(editor: Editor) {
	const changes = tableChangesAt(editor.state, selectedIn(editor));
	if (!changes) throw new Error("The cells aren't in the editor's deck");
	return Object.fromEntries(changes.map(({ change, blocked }) => [change, blocked]));
}

/** Settles each suggestion pending in `editor`'s deck, `how`, as a suggested column is one for each of its cells. */
function settleEverySuggestion(editor: Editor, how: "accept" | "reject") {
	const pending = pendingSuggestions(editor.state.doc);
	if (pending.length === 0) throw new Error("No suggestion");
	for (const { id } of pending) settlingSuggestion(id, how)(editor.state, editor.view.dispatch);
}

describe("a table's rows, added from a cell", () => {
	it("adds a row below the header row as plain cells, under it", () => {
		const { kim, sam } = twoMembersIn(tableSlide("Risks", tableHtml(RISKS)));
		caretIn(kim, 0, 2);

		make(kim, "insertRowBelow");

		expect(rowsOf(sam.state.doc)).toEqual([
			["th Risk", "th Owner", "th Due"],
			["td ", "td ", "td "],
			["td Holiday slowdown", "td Kim", "td Dec"],
			["td Pricing review", "td Sam", "td Jan"],
		]);
	});

	it("adds a row above the first row of a table with no header row", () => {
		const { kim, sam } = twoMembersIn(tableSlide("Risks", tableHtml({ rows: RISKS.rows })));
		caretIn(kim, 0, 0);

		make(kim, "insertRowAbove");

		expect(rowsOf(sam.state.doc)[0]).toEqual(["td ", "td ", "td "]);
	});
});

describe("a table's columns, added from a cell", () => {
	it.each([
		["left of", "insertColumnLeft", 1],
		["right of", "insertColumnRight", 2],
	] as const)(
		"adds an empty column %s the cell with the caret, its cell in the header row a header",
		(_, change, added) => {
			const { kim, sam } = twoMembersIn(tableSlide("Risks", tableHtml(RISKS)));
			caretIn(kim, 1, 1);

			make(kim, change);

			const rows = rowsOf(sam.state.doc);
			expect(rows.map((cells) => cells[added])).toEqual(["th ", "td ", "td "]);
			expect(rows.map((cells) => cells.length)).toEqual([4, 4, 4]);
		},
	);

	it("keeps a table of a header row alone a header row, with a column added right of its last column", () => {
		const alone = tableHtml({ header: ["Risk", "Owner"], rows: [] });
		const { kim, sam } = twoMembersIn(tableSlide("Risks", alone));
		caretIn(kim, 0, 1);

		make(kim, "insertColumnRight");

		expect(rowsOf(sam.state.doc)).toEqual([["th Risk", "th Owner", "th "]]);
	});
});

describe("a table's rows and columns, deleted from its cells", () => {
	it("deletes every row, or every column, the selected cells are in", () => {
		const { kim, sam } = twoMembersIn(tableSlide("Risks", tableHtml(RISKS)));
		selectCells(kim, [1, 0], [2, 1]);
		make(kim, "deleteColumn");
		expect(rowsOf(sam.state.doc)).toEqual([["th Due"], ["td Dec"], ["td Jan"]]);

		selectCells(kim, [1, 0], [2, 0]);
		make(kim, "deleteRow");
		expect(rowsOf(sam.state.doc)).toEqual([["th Due"]]);
	});

	it("deletes only the row with the head of words selected across rows", () => {
		const { kim, sam } = twoMembersIn(tableSlide("Risks", tableHtml(RISKS)));
		const { doc } = kim.state;
		const [anchor, head] = [wordsStart(doc, 1, 0) + 2, wordsStart(doc, 2, 1) + 2];
		kim.view.dispatch(kim.state.tr.setSelection(TextSelection.create(doc, anchor, head)));

		make(kim, "deleteRow");

		expect(rowsOf(sam.state.doc)).toEqual([
			["th Risk", "th Owner", "th Due"],
			["td Holiday slowdown", "td Kim", "td Dec"],
		]);
	});

	it("leaves a row of a row header and plain cells a row of the body when its plain cells' columns are deleted, in a table with a header row", () => {
		const body = (words: string, owner: string) =>
			`<tr><th><p>${words}</p></th><td><p>${owner}</p></td></tr>`;
		const table = `<table><tbody><tr><th><p>Risk</p></th><th><p>Owner</p></th></tr>${body("Holiday slowdown", "Kim")}${body("Pricing review", "Sam")}</tbody></table>`;
		const { kim, sam } = twoMembersIn(tableSlide("Risks", table));
		caretIn(kim, 2, 1);

		make(kim, "deleteColumn");

		expect(rowsOf(sam.state.doc)).toEqual([
			["th Risk"],
			["td Holiday slowdown"],
			["td Pricing review"],
		]);
	});
});

describe("what a table keeps", () => {
	it("puts no row above the header row, and never deletes the header row", () => {
		const { kim } = twoMembersIn(tableSlide("Risks", tableHtml(RISKS)));
		caretIn(kim, 0, 1);

		expect(blockedIn(kim)).toEqual({
			insertRowAbove: "aboveHeaderRow",
			insertRowBelow: undefined,
			insertColumnLeft: undefined,
			insertColumnRight: undefined,
			deleteRow: "headerRow",
			deleteColumn: undefined,
		});
		expect(changeTable(kim.state, selectedIn(kim), "insertRowAbove")).toBeUndefined();
		expect(changeTable(kim.state, selectedIn(kim), "deleteRow")).toBeUndefined();
	});

	it("keeps a row of a table with no header row when its every row is selected", () => {
		const { kim } = twoMembersIn(tableSlide("Risks", tableHtml({ rows: RISKS.rows })));
		selectCells(kim, [0, 0], [1, 2]);

		expect(blockedIn(kim)).toEqual({
			insertRowAbove: undefined,
			insertRowBelow: undefined,
			insertColumnLeft: undefined,
			insertColumnRight: undefined,
			deleteRow: "lastRow",
			deleteColumn: "lastColumn",
		});
	});

	it("adds no third column to a table with no widths in a box 80 pixels wide, 10 of them padding either side, too narrow for three of the narrowest columns", () => {
		const two = tableHtml({ header: ["Risk", "Owner"], rows: [["Holiday slowdown", "Kim"]] });
		const { kim } = twoMembersIn(tableSlide("Risks", two, "width: 80px; padding: 0 10px"));
		caretIn(kim, 1, 0);

		expect(blockedIn(kim)).toMatchObject({
			insertColumnLeft: "noRoomForColumn",
			insertColumnRight: "noRoomForColumn",
		});
	});
});

describe("the cells a change is made where", () => {
	const DECK = tableSlide("Risks", tableHtml(RISKS));

	it("are followed through another member's changes, and the change made to them alone", () => {
		const { kim, sam } = twoMembersIn(DECK);
		selectCells(kim, [1, 0], [2, 0]);
		const followed = followTableCells(kim.state, selectedIn(kim));
		if (!followed) throw new Error("The cells can't be followed");

		sam.view.dispatch(addSlide(sam.state, 0 as SlideIndex, "bullets"));
		caretIn(sam, 1, 1);
		sam.view.dispatch(sam.state.tr.insertText("Kim and ", wordsStart(sam.state.doc, 1, 1)));
		const cells = whereFollowedTableCellsAre(kim.state.doc, followed);
		const deleting = cells && changeTable(kim.state, cells, "deleteRow");
		if (!deleting) throw new Error("The cells weren't found");
		kim.view.dispatch(deleting);

		expect(rowsOf(sam.state.doc)).toEqual([["th Risk", "th Owner", "th Due"]]);
	});

	it("are followed across a row with a cell merged into the next, and changed as selected", () => {
		const merged =
			"<table><tbody><tr><th><p>Risk</p></th><th><p>Owner</p></th><th><p>Due</p></th></tr>" +
			'<tr><td><p>Holiday slowdown</p></td><td rowspan="2"><p>Kim</p></td><td><p>Dec</p></td></tr>' +
			"<tr><td><p>Pricing review</p></td><td><p>Jan</p></td></tr></tbody></table>";
		const { kim, sam } = twoMembersIn(tableSlide("Risks", merged));
		selectCells(kim, [1, 0], [1, 2]);
		const selected = selectedIn(kim);
		const followed = followTableCells(kim.state, selected);
		const cells = followed && whereFollowedTableCellsAre(kim.state.doc, followed);
		if (!cells) throw new Error("The cells weren't found");

		for (const change of TABLE_CHANGES) {
			expect(changeTable(kim.state, cells, change)?.doc.toJSON()).toEqual(
				changeTable(kim.state, selected, change)?.doc.toJSON(),
			);
		}
		const deleting = changeTable(kim.state, cells, "deleteRow");
		if (!deleting) throw new Error("No deleteRow");
		kim.view.dispatch(deleting);
		expect(rowsOf(sam.state.doc)).toEqual([
			["th Risk", "th Owner", "th Due"],
			["td Pricing review", "td Kim", "td Jan"],
		]);
	});

	it.each([
		[
			"deletes their row, so the row after it isn't deleted in its place",
			(sam: Editor) => {
				caretIn(sam, 1, 1);
				make(sam, "deleteRow");
			},
		],
		[
			"adds a row between them",
			(sam: Editor) => {
				caretIn(sam, 1, 1);
				make(sam, "insertRowBelow");
			},
		],
	])("are gone once another member %s", (_, change) => {
		const { kim, sam } = twoMembersIn(DECK);
		selectCells(kim, [1, 0], [2, 0]);
		const followed = followTableCells(kim.state, selectedIn(kim));
		if (!followed) throw new Error("The cells can't be followed");

		change(sam);

		expect(whereFollowedTableCellsAre(kim.state.doc, followed)).toBeUndefined();
	});

	it("are none of another deck, as the deck was before a change", () => {
		const { kim, sam } = twoMembersIn(DECK);
		caretIn(kim, 1, 0);
		const before = selectedIn(kim);

		sam.view.dispatch(addSlide(sam.state, 0 as SlideIndex, "bullets"));

		expect(tableChangesAt(kim.state, before)).toBeUndefined();
		expect(changeTable(kim.state, before, "deleteRow")).toBeUndefined();
	});
});

describe("a table whose columns have widths", () => {
	it.each([
		["left of the first", "insertColumnLeft", 0, [86, 85, 172, 257]],
		["right of the last", "insertColumnRight", 2, [67, 133, 200, 200]],
	] as const)(
		"gives a column added %s the width of the one beside it, and keeps the table's width",
		(_, change, column, widths) => {
			const { kim, sam } = twoMembersIn(tableSlide("Risks", tableHtml(SIZED_RISKS)));
			caretIn(kim, 1, column);

			make(kim, change);

			const cellWidths = widths.map((width) => [width]);
			expect(widthsOf(sam.state.doc)).toEqual([cellWidths, cellWidths, cellWidths]);
		},
	);

	it("gives the width of the columns deleted back to the others, keeping the table's width", () => {
		const { kim, sam } = twoMembersIn(tableSlide("Risks", tableHtml(SIZED_RISKS)));
		caretIn(kim, 1, 1);

		make(kim, "deleteColumn");

		const cellWidths = [[150], [450]];
		expect(widthsOf(sam.state.doc)).toEqual([cellWidths, cellWidths, cellWidths]);
	});

	it("draws no column narrower than the table draws one, keeping the width the table is drawn", () => {
		// Drawn 25, 25 and 100 pixels wide, 150 in all.
		const narrow = { ...RISKS, widths: [1, 1, 100] };
		const { kim, sam } = twoMembersIn(tableSlide("Risks", tableHtml(narrow)));
		caretIn(kim, 1, 2);

		make(kim, "insertColumnRight");

		const cellWidths = [[25], [25], [50], [50]];
		expect(widthsOf(sam.state.doc)).toEqual([cellWidths, cellWidths, cellWidths]);
	});

	it("adds no column to a table too narrow for another", () => {
		const narrow = {
			header: ["Risk", "Owner"],
			rows: [["Holiday slowdown", "Kim"]],
			widths: [30, 30],
		};
		const { kim, sam } = twoMembersIn(tableSlide("Risks", tableHtml(narrow)));
		caretIn(kim, 1, 0);

		expect(blockedIn(kim)).toMatchObject({
			insertColumnLeft: "noRoomForColumn",
			insertColumnRight: "noRoomForColumn",
		});
		expect(changeTable(kim.state, selectedIn(kim), "insertColumnLeft")).toBeUndefined();
		make(kim, "insertRowBelow");
		expect(widthsOf(sam.state.doc)[2]).toEqual([[30], [30]]);
	});
});

describe("a table's rows and columns, with suggestions", () => {
	it("can't be changed while the member is suggesting", () => {
		const { kim } = twoMembersIn(tableSlide("Risks", tableHtml(SIZED_RISKS)));
		enableSuggestChanges(kim.state, kim.view.dispatch);
		caretIn(kim, 1, 1);

		for (const change of TABLE_CHANGES) {
			expect(blockedIn(kim)[change]).toBe("suggesting");
			expect(changeTable(kim.state, selectedIn(kim), change)).toBeUndefined();
		}
	});

	it("keeps a row or column holding another member's suggestion until it is accepted", () => {
		const { kim, sam } = twoMembersIn(tableSlide("Risks", tableHtml(RISKS)));
		enableSuggestChanges(sam.state, sam.view.dispatch);
		sam.view.dispatch(sam.state.tr.insertText(" soon", cellStart(sam.state.doc, 2, 1) + 5));
		caretIn(kim, 2, 1);

		expect(blockedIn(kim)).toMatchObject({
			deleteRow: "suggestionInRow",
			deleteColumn: "suggestionInColumn",
		});
		caretIn(kim, 1, 0);
		expect(blockedIn(kim)).toMatchObject({ deleteRow: undefined, deleteColumn: undefined });

		settleEverySuggestion(sam, "accept");
		caretIn(kim, 2, 1);
		expect(blockedIn(kim)).toMatchObject({ deleteRow: undefined, deleteColumn: undefined });
	});

	it.each([
		["a row", "accepted", "accept"],
		["a column", "undone", "reject"],
	] as const)(
		"can't be changed while another member suggests %s, until it is %s",
		(added, _, how) => {
			const { kim, sam } = twoMembersIn(tableSlide("Risks", tableHtml(SIZED_RISKS)));
			enableSuggestChanges(sam.state, sam.view.dispatch);
			// A row as the Tab key adds one, after the last cell.
			caretIn(sam, 2, 2);
			if (added === "a row") sam.commands.addRowAfter();
			else sam.commands.addColumnAfter();
			caretIn(kim, 1, 0);

			for (const change of TABLE_CHANGES) {
				expect(blockedIn(kim)[change]).toBe("suggestedRowsAndColumns");
				expect(changeTable(kim.state, selectedIn(kim), change)).toBeUndefined();
			}

			settleEverySuggestion(sam, how);
			caretIn(kim, 1, 0);
			expect(blockedIn(kim)).toMatchObject({ insertRowBelow: undefined, deleteRow: undefined });
		},
	);
});
