import { deckFromHtml } from "@sugabots/contracts/deck-html";
import { liveDocumentExtensions } from "@sugabots/contracts/live-document";
import { FIRST_BOX_IN_SLIDE } from "@sugabots/contracts/live-slides";
import { Editor } from "@tiptap/core";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import { afterEach, describe, expect, it } from "vitest";
import { SUGGESTING_CORE_EXTENSIONS } from "@/lib/suggesting.ts";
import { deckStage, slideInView } from "./deck-stage.ts";

const editors: Editor[] = [];
afterEach(() => {
	for (const editor of editors.splice(0)) editor.destroy();
});

/** A slide of `layout` holding `boxes`, then `notes`, as a deck's HTML writes it. */
const slide = (layout: string, boxes: string[], notes = "") =>
	`<section data-slide data-layout="${layout}"><div data-slide-body>${boxes.join("")}</div>${notes}</section>`;

/** A box for `role` holding `html`. */
const box = (role: string, html: string) => `<div data-slide-box data-role="${role}">${html}</div>`;

const GOALS = slide(
	"bullets",
	[
		box("title", "<h2>Goals</h2>"),
		box("body", "<ul><li><p>Ship on Friday</p></li><li><p>Tell support first</p></li></ul>"),
	],
	"<aside data-speaker-notes><p>Welcome everyone.</p><p>Then the dates.</p></aside>",
);
const THANKS = slide("title", [box("title", "<h2>Thanks</h2>")]);

/** A slide whose table box holds a line, then a table of a row of two cells with words and an empty one. */
const RESULTS = slide("table", [
	box("title", "<h2>Results</h2>"),
	box(
		"table",
		"<p>By team</p><table><tbody><tr><td><p>Alpha</p></td><td><p>Bravo</p></td><td><p></p></td></tr></tbody></table>",
	),
]);

/** An editor on the deck `html` writes, Goals then Thanks by default, with the stage's part of a deck's editor. */
function deckEditor(html = GOALS + THANKS) {
	const editor = new Editor({
		element: document.createElement("div"),
		enableCoreExtensions: SUGGESTING_CORE_EXTENSIONS,
		extensions: [
			...liveDocumentExtensions({ kind: "slides", undo: false }),
			deckStage({ onUnderSlide: () => {}, onAddImage: undefined }),
		],
		content: deckFromHtml(html, new DOMParser()).toJSON(),
	});
	editors.push(editor);
	return editor;
}

/** Where the first place `words` appear in `editor`'s deck ends. */
function endOf(editor: Editor, words: string): number {
	let at: number | undefined;
	editor.state.doc.descendants((node, pos) => {
		const index = node.text?.indexOf(words) ?? -1;
		if (index >= 0) at ??= pos + index + words.length;
		return at === undefined;
	});
	if (at === undefined) throw new Error(`No "${words}" in the deck`);
	return at;
}

/** Puts `editor`'s caret just after the first place `words` appear. */
function caretAfter(editor: Editor, words: string) {
	const caret = TextSelection.create(editor.state.doc, endOf(editor, words));
	editor.view.dispatch(editor.state.tr.setSelection(caret));
}

/** Presses Ctrl+A in `editor`, as a member does, saying whether the editor took the key. */
function pressSelectAll(editor: Editor): boolean {
	// The test's browser isn't a Mac's, so the editor reads Ctrl, not Cmd, as the key for its shortcuts.
	const press = new KeyboardEvent("keydown", {
		key: "a",
		ctrlKey: true,
		bubbles: true,
		cancelable: true,
	});
	editor.view.dom.dispatchEvent(press);
	return press.defaultPrevented;
}

/** The text the selection covers, a line for each block. */
const selectedText = (editor: Editor) => {
	const { from, to } = editor.state.selection;
	return editor.state.doc.textBetween(from, to, "\n");
};

describe("Ctrl+A on the stage", () => {
	it("selects the text of the box the caret is in, keeping its slide in view", () => {
		const editor = deckEditor();
		caretAfter(editor, "Ship");

		expect(pressSelectAll(editor)).toBe(true);

		expect(slideInView(editor.state)).toBe(0);
		expect(editor.state.selection).toBeInstanceOf(TextSelection);
		expect(selectedText(editor)).toBe("Ship on Friday\nTell support first");

		const selected = editor.state.selection;
		pressSelectAll(editor);
		expect(editor.state.selection.eq(selected)).toBe(true);
	});

	it("selects the text of the slide's notes when the caret is in them", () => {
		const editor = deckEditor();
		caretAfter(editor, "Welcome");

		pressSelectAll(editor);

		expect(selectedText(editor)).toBe("Welcome everyone.\nThen the dates.");
		expect(slideInView(editor.state)).toBe(0);
	});

	it("selects the text of a box selected whole", () => {
		const editor = deckEditor();
		// Goals is the first slide, so it starts at 0, and its title is its first box.
		editor.view.dispatch(
			editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, FIRST_BOX_IN_SLIDE)),
		);

		pressSelectAll(editor);

		expect(editor.state.selection).toBeInstanceOf(TextSelection);
		expect(selectedText(editor)).toBe("Goals");
		expect(slideInView(editor.state)).toBe(0);
	});

	it("selects all the text of a box whose table ends on an empty cell", () => {
		const editor = deckEditor(RESULTS + THANKS);
		caretAfter(editor, "Bravo");

		pressSelectAll(editor);

		expect(selectedText(editor)).toBe("By team\nAlpha\nBravo");
		expect(slideInView(editor.state)).toBe(0);
	});

	it("takes the key and leaves a selection across two boxes as it is", () => {
		const editor = deckEditor();
		const acrossBoxes = TextSelection.create(
			editor.state.doc,
			endOf(editor, "Goals"),
			endOf(editor, "Ship"),
		);
		editor.view.dispatch(editor.state.tr.setSelection(acrossBoxes));

		expect(pressSelectAll(editor)).toBe(true);

		expect(editor.state.selection.eq(acrossBoxes)).toBe(true);
		expect(slideInView(editor.state)).toBe(0);
	});
});
