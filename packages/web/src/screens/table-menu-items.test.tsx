import { fireEvent, render, screen } from "@testing-library/react";
import type { Node } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";
import { CellSelection, TableMap } from "@tiptap/pm/tables";
import { type Editor, useEditorState } from "@tiptap/react";
import { describe, expect, it, vi } from "vitest";
import { twoMembersIn } from "@/lib/deck.test-support.ts";
import { slidesOf } from "@/lib/deck.ts";
import { DRAWN_BOX } from "./slide-drawing.tsx";
import { useSlideMenu } from "./slide-menu.tsx";

/** A slide of the table layout holding a table of risks, under a header row. */
const RISKS =
	`<section data-slide data-layout="table"><div data-slide-body><div data-slide-box data-role="title"><h2>Risks</h2></div><div data-slide-box data-role="table"><table><tbody>
<tr><th><p>Risk</p></th><th><p>Owner</p></th></tr>
<tr><td><p>Holiday slowdown</p></td><td><p>Kim</p></td></tr>
<tr><td><p>Pricing review</p></td><td><p>Sam</p></td></tr>
<tr><td><p>Hiring</p></td><td><p>Ana</p></td></tr>
</tbody></table></div></div></section>`.replaceAll("\n", "");

/** `editor`'s first slide on a stage with the slide's menu, as the deck's stage holds them. */
function SlideOnStage({ editor }: { editor: Editor }) {
	const deck = useEditorState({ editor, selector: ({ editor }) => editor.state.doc });
	const { stageProps, menu } = useSlideMenu(editor, {
		slide: slidesOf(deck)[0],
		editable: true,
		boxesEditable: true,
		onAddBox: () => {},
	});
	return (
		<>
			<div {...stageProps} ref={(stage) => stage?.append(editor.view.dom)} />
			{menu}
		</>
	);
}

/** Where the cell at `row` and `column` of the deck's table starts. */
function cellStart(deck: Node, row: number, column: number): number {
	let start: number | undefined;
	deck.descendants((node, pos) => {
		if (node.type.name !== "table") return start === undefined;
		const map = TableMap.get(node);
		start = pos + 1 + (map.map[row * map.width + column] ?? 0);
		return false;
	});
	if (start === undefined) throw new Error("No table");
	return start;
}

/** Each row of the deck's table, by its cells' words. */
function rowsOf(deck: Node): string[][] {
	const rows: string[][] = [];
	deck.descendants((node) => {
		if (node.type.name === "tableRow") rows.push(node.children.map((cell) => cell.textContent));
		return true;
	});
	return rows;
}

/**
 * Right-clicks `element` of `editor`'s slide, the pointer over the words at
 * `pos`: jsdom lays nothing out, so where the pointer is in the words is said
 * for it.
 */
function rightClick(editor: Editor, element: Element, pos: number) {
	vi.spyOn(editor.view, "posAtCoords").mockReturnValue({ pos, inside: pos, affinity: 0 });
	fireEvent.pointerDown(element, { pointerType: "mouse", button: 2 });
	fireEvent.mouseDown(element, { button: 2 });
	fireEvent.contextMenu(element, { button: 2 });
}

/** How `editor` draws the words of the cell starting at `cell`. */
function drawnWordsOf(editor: Editor, cell: number): HTMLElement {
	const words = editor.view.nodeDOM(cell)?.firstChild;
	if (!(words instanceof HTMLElement)) throw new Error("No cell drawn");
	return words;
}

const tableItem = (label: string) =>
	screen.findByRole("menuitem", { name: new RegExp(`^${label}`) });

describe("a slide's menu opened in a table's cells", () => {
	it("keeps the selected cells when one of them other than the first is right-clicked, and deletes every row they are in", async () => {
		const { kim } = twoMembersIn(RISKS);
		render(<SlideOnStage editor={kim} />);
		const { doc } = kim.state;
		const [first, last] = [cellStart(doc, 1, 0), cellStart(doc, 2, 1)];
		kim.view.dispatch(kim.state.tr.setSelection(CellSelection.create(doc, first, last)));
		const clicked = cellStart(doc, 2, 0);

		rightClick(kim, drawnWordsOf(kim, clicked), clicked + 3);
		fireEvent.click(await tableItem("Delete row"));

		expect(rowsOf(kim.state.doc)).toEqual([
			["Risk", "Owner"],
			["Hiring", "Ana"],
		]);
	});

	it("changes the cell right-clicked among words selected across cells, not the cells between the words' ends", async () => {
		const { kim } = twoMembersIn(RISKS);
		render(<SlideOnStage editor={kim} />);
		const { doc } = kim.state;
		// From the first risk's words to the second's, over the first risk's owner.
		const [from, to] = [cellStart(doc, 1, 0) + 3, cellStart(doc, 2, 0) + 3];
		kim.view.dispatch(kim.state.tr.setSelection(TextSelection.create(doc, from, to)));
		const owner = cellStart(doc, 1, 1);

		rightClick(kim, drawnWordsOf(kim, owner), owner + 3);
		fireEvent.click(await tableItem("Delete column"));

		expect(rowsOf(kim.state.doc)).toEqual([
			["Risk"],
			["Holiday slowdown"],
			["Pricing review"],
			["Hiring"],
		]);
	});

	it("offers no change to the table when right-clicked in its box below it", async () => {
		const { kim } = twoMembersIn(RISKS);
		render(<SlideOnStage editor={kim} />);
		const lastCell = cellStart(kim.state.doc, 3, 1);
		const box = drawnWordsOf(kim, lastCell).closest(DRAWN_BOX);
		if (!box) throw new Error("No box drawn");

		// The stage puts the caret at the words nearest the pointer, in the table's last cell.
		rightClick(kim, box, lastCell + 3);

		expect(await screen.findByRole("menuitem", { name: /^Copy/ })).toBeDefined();
		expect(screen.queryByRole("menuitem", { name: /^Delete row/ })).toBeNull();
	});
});
