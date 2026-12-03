import { enableSuggestChanges } from "@handlewithcare/prosemirror-suggest-changes";
import { type CurrentUser, MARKDOWN_FILE_KIND } from "@sugabots/contracts";
import {
	liveDocumentExtensions,
	SUGGESTED_DELETION,
	SUGGESTED_INSERTION,
} from "@sugabots/contracts/live-document";
import { fireEvent } from "@testing-library/react";
import { Editor } from "@tiptap/core";
import { Collaboration } from "@tiptap/extension-collaboration";
import { yUndoPluginKey } from "@tiptap/y-tiptap";
import { afterEach, describe, expect, it } from "vitest";
import { applyUpdate, Doc } from "yjs";
import { SUGGESTING_CORE_EXTENSIONS, suggestingAs } from "./suggesting.ts";
import { pendingSuggestions, settlingSuggestion } from "./suggestions.ts";

const editors: Editor[] = [];
afterEach(() => {
	for (const editor of editors.splice(0)) editor.destroy();
});

/** Two members in one live document, each in their own editor, with what either does reaching the other. */
function twoMembers() {
	const [kims, sams] = [new Doc(), new Doc()];
	kims.on("update", (update, origin) => origin !== "sync" && applyUpdate(sams, update, "sync"));
	sams.on("update", (update, origin) => origin !== "sync" && applyUpdate(kims, update, "sync"));
	const editorOf = (document: Doc, member: Pick<CurrentUser, "id" | "name">) => {
		const editor = new Editor({
			element: window.document.createElement("div"),
			enableCoreExtensions: SUGGESTING_CORE_EXTENSIONS,
			extensions: [
				...liveDocumentExtensions({ kind: MARKDOWN_FILE_KIND, undo: false }),
				suggestingAs(() => member),
				Collaboration.configure({ document }),
			],
		});
		editors.push(editor);
		return editor;
	};
	const [kim, sam] = [
		editorOf(kims, { id: "kim-id", name: "Kim" }),
		editorOf(sams, { id: "sam-id", name: "Sam" }),
	];
	kim.commands.setContent("<p>Ship on Friday.</p><p>Tell support.</p>");
	return { kim, sam };
}

const lines = (editor: Editor) => editor.getText({ blockSeparator: " | " });

/** The first paragraph, with words proposed for removal as `[-…-]` and proposed words as `[+…+]`. */
function markedFirstLine(editor: Editor): string {
	let line = "";
	editor.state.doc.child(0).forEach((inline) => {
		const text = inline.text ?? "";
		const names = inline.marks.map((mark) => mark.type.name);
		if (names.includes(SUGGESTED_DELETION)) line += `[-${text}-]`;
		else if (names.includes(SUGGESTED_INSERTION)) line += `[+${text}+]`;
		else line += text;
	});
	return line;
}

describe("suggesting mode, with somebody else in the document", () => {
	it("leaves what the member types for the other to accept", () => {
		const { kim, sam } = twoMembers();
		enableSuggestChanges(kim.state, kim.view.dispatch);

		kim.chain().setTextSelection({ from: 9, to: 15 }).insertContent("Monday").run();

		expect(pendingSuggestions(sam.state.doc)).toMatchObject([
			{
				by: { kind: "member", memberId: "kim-id", name: "Kim" },
				removes: "Friday",
				adds: "Monday",
			},
		]);
		const [suggestion] = pendingSuggestions(sam.state.doc);
		settlingSuggestion(suggestion?.id ?? "", "accept")(sam.state, sam.view.dispatch);
		expect(lines(kim)).toBe("Ship on Monday. | Tell support.");
		expect(pendingSuggestions(kim.state.doc)).toEqual([]);
	});

	it("carries a suggestion to remove a whole paragraph, which the other accepts", () => {
		const { kim, sam } = twoMembers();
		enableSuggestChanges(kim.state, kim.view.dispatch);
		const second = kim.state.doc.child(0).nodeSize;

		kim.view.dispatch(kim.state.tr.delete(second, kim.state.doc.content.size));

		// Still there for both, and proposed for removal for both.
		expect(lines(sam)).toBe("Ship on Friday. | Tell support.");
		expect(pendingSuggestions(sam.state.doc)).toMatchObject([{ removes: "Tell support." }]);
		const [suggestion] = pendingSuggestions(sam.state.doc);
		settlingSuggestion(suggestion?.id ?? "", "accept")(sam.state, sam.view.dispatch);
		expect(lines(sam)).toBe("Ship on Friday.");
		expect(lines(kim)).toBe("Ship on Friday.");
		expect(pendingSuggestions(kim.state.doc)).toEqual([]);
	});

	it("keeps edits to separate paragraphs in one text transaction independently reviewable", () => {
		const { kim, sam } = twoMembers();
		enableSuggestChanges(kim.state, kim.view.dispatch);
		const secondStart = kim.state.doc.child(0).nodeSize + 1;

		kim.view.dispatch(kim.state.tr.insertText("Also ", secondStart).insertText("Please ", 1));

		expect(pendingSuggestions(sam.state.doc)).toMatchObject([
			{ adds: "Please " },
			{ adds: "Also " },
		]);
	});

	it("carries a suggestion to add a whole paragraph, which the other rejects", () => {
		const { kim, sam } = twoMembers();
		enableSuggestChanges(kim.state, kim.view.dispatch);

		kim.view.dispatch(
			kim.state.tr.insert(
				kim.state.doc.content.size,
				kim.schema.node("paragraph", null, [kim.schema.text("Brief sales too.")]),
			),
		);

		expect(pendingSuggestions(sam.state.doc)).toMatchObject([{ adds: "Brief sales too." }]);
		const [suggestion] = pendingSuggestions(sam.state.doc);
		settlingSuggestion(suggestion?.id ?? "", "reject")(sam.state, sam.view.dispatch);
		expect(lines(sam)).toBe("Ship on Friday. | Tell support.");
		expect(lines(kim)).toBe("Ship on Friday. | Tell support.");
	});

	it("takes back the member's suggestion to remove a whole paragraph with one undo, and nothing before it", () => {
		const { kim, sam } = twoMembers();
		const undoing = yUndoPluginKey.getState(kim.state)?.undoManager;
		undoing?.stopCapturing();
		kim.commands.insertContentAt("Ship on Friday".length + 1, " at noon");
		undoing?.stopCapturing();
		enableSuggestChanges(kim.state, kim.view.dispatch);
		const second = kim.state.doc.child(0).nodeSize;
		kim.view.dispatch(kim.state.tr.delete(second, kim.state.doc.content.size));
		undoing?.stopCapturing();
		expect(pendingSuggestions(sam.state.doc)).toHaveLength(1);

		kim.commands.undo();

		expect(pendingSuggestions(sam.state.doc)).toEqual([]);
		expect(lines(sam)).toBe("Ship on Friday at noon. | Tell support.");
	});

	it("keeps what the member types on from their own suggestion in that suggestion", () => {
		const { kim, sam } = twoMembers();
		enableSuggestChanges(kim.state, kim.view.dispatch);
		const end = "Ship on Friday".length + 1;

		kim.commands.insertContentAt(end, " or");
		kim.commands.insertContentAt(end + " or".length, " Monday");

		expect(pendingSuggestions(sam.state.doc)).toMatchObject([{ adds: " or Monday" }]);
	});

	it.each([
		["Kim", "just before", "Ship on ".length],
		["Kim", "inside", "Ship on Fri".length],
		["Kim", "just after", "Ship on Friday".length],
		["Sam", "just before", "Ship on ".length],
		["Sam", "inside", "Ship on Fri".length],
		["Sam", "just after", "Ship on Friday".length],
	] as const)(
		"puts what the member types after words %s proposes removing when typed %s them, leaving the removal whole",
		(remover, _, offset) => {
			const { kim, sam } = twoMembers();
			for (const editor of [kim, sam]) enableSuggestChanges(editor.state, editor.view.dispatch);
			const removing = remover === "Kim" ? kim : sam;
			const friday = { from: "Ship on ".length + 1, to: "Ship on Friday".length + 1 };
			removing.view.dispatch(removing.state.tr.delete(friday.from, friday.to));

			kim.view.dispatch(kim.state.tr.insertText("Monday", offset + 1));

			expect(markedFirstLine(sam)).toBe("Ship on [-Friday-][+Monday+].");
		},
	);

	it("changes the document at once while the member is editing", () => {
		const { kim, sam } = twoMembers();

		kim.chain().setTextSelection({ from: 9, to: 15 }).insertContent("Monday").run();

		expect(lines(sam)).toBe("Ship on Monday. | Tell support.");
		expect(pendingSuggestions(sam.state.doc)).toEqual([]);
	});
});

describe("the clipboard", () => {
	it("copies a document without suggestions as it reads", () => {
		const { sam } = twoMembers();
		sam.commands.selectAll();

		const clipboard = taken(sam, "copy");

		expect(clipboard.get("text/plain")).toBe("Ship on Friday.\n\nTell support.");
		expect(clipboard.get("text/html")).toContain("<p>Tell support.</p>");
	});

	it.each(["copy", "cut"] as const)(
		"puts the selection as accepting its suggestions would leave it on the clipboard, on a %s",
		(how) => {
			const { kim, sam } = twoMembers();
			enableSuggestChanges(kim.state, kim.view.dispatch);
			kim.chain().setTextSelection({ from: 9, to: 15 }).insertContent("Monday").run();
			const second = kim.state.doc.child(0).nodeSize;
			kim.view.dispatch(kim.state.tr.delete(second, kim.state.doc.content.size));
			// From the middle of the first paragraph into the one Kim proposes removing.
			sam.commands.setTextSelection({ from: positionOf(sam, "on "), to: positionOf(sam, "port") });

			const clipboard = taken(sam, how);

			expect(clipboard.get("text/plain")).toBe("on Monday.");
			const html = clipboard.get("text/html");
			expect(html).toContain(">on Monday.</p>");
			expect(html).not.toMatch(/Friday|Tell|data-id|<del|<ins/);
			expect(lines(sam)).toBe(
				how === "copy" ? "Ship on FridayMonday. | Tell support." : "Ship port.",
			);
		},
	);

	it.each(["editing", "suggesting"] as const)(
		"keeps a suggestion's words out of that suggestion when pasted in %s mode",
		(mode) => {
			const { kim, sam } = twoMembers();
			enableSuggestChanges(kim.state, kim.view.dispatch);
			kim.chain().setTextSelection({ from: 9, to: 15 }).insertContent("Monday").run();
			sam.commands.setNodeSelection(0);
			const clipboard = taken(sam, "copy");
			if (mode === "suggesting") enableSuggestChanges(sam.state, sam.view.dispatch);
			sam.commands.setTextSelection(sam.state.doc.content.size - 1);

			paste(sam, clipboard);

			expect(lines(sam)).toBe("Ship on FridayMonday. | Tell support. | Ship on Monday.");
			expect(struck(sam)).toEqual([]);
			const kims = { by: { name: "Kim" }, removes: "Friday", adds: "Monday" };
			const sams = { by: { name: "Sam" }, removes: "", adds: "Ship on Monday." };
			expect(pendingSuggestions(kim.state.doc)).toMatchObject(
				mode === "editing" ? [kims] : [kims, sams],
			);
			const [kimsSuggestion] = pendingSuggestions(sam.state.doc);
			settlingSuggestion(kimsSuggestion?.id ?? "", "reject")(sam.state, sam.view.dispatch);
			expect(lines(kim)).toBe("Ship on Friday. | Tell support. | Ship on Monday.");
		},
	);

	it("pastes tracked HTML as ordinary words and keeps intentional strikethrough", () => {
		const { sam } = twoMembers();
		sam.commands.setTextSelection(sam.state.doc.content.size - 1);
		const html =
			'<p><del data-id="2" data-inline="true">Thu</del><ins data-id="2">Fri</ins> <s>old</s></p>';

		paste(sam, new Map([["text/html", html]]));

		expect(sam.state.doc.lastChild?.textContent).toBe("Tell support.Fri old");
		expect(struck(sam)).toEqual(["old"]);
		expect(pendingSuggestions(sam.state.doc)).toEqual([]);
	});

	it("keeps Sam's paste when Kim undoes the suggested deletion beside it", () => {
		const { kim, sam } = twoMembers();
		enableSuggestChanges(kim.state, kim.view.dispatch);
		kim.view.dispatch(kim.state.tr.delete(positionOf(kim, "Friday"), positionOf(kim, ".")));
		const [removal] = pendingSuggestions(kim.state.doc);
		enableSuggestChanges(sam.state, sam.view.dispatch);
		sam.commands.setTextSelection(positionOf(sam, "."));

		paste(sam, new Map([["text/plain", "Monday"]]));
		expect(settlingSuggestion(removal?.id ?? "", "reject")(kim.state, kim.view.dispatch)).toBe(
			true,
		);

		expect(markedFirstLine(sam)).toBe("Ship on Friday[+Monday+].");
		expect(pendingSuggestions(sam.state.doc)).toMatchObject([
			{ by: { name: "Sam" }, adds: "Monday" },
		]);
	});

	it.each([
		["editing", "Ship on [-Fri-]Mon[-day-]."],
		["suggesting", "Ship on [-Friday-][+Mon+]."],
	] as const)(
		"pastes plain text among words proposed for removal as text, in %s mode",
		(mode, after) => {
			const { kim, sam } = twoMembers();
			enableSuggestChanges(kim.state, kim.view.dispatch);
			kim.view.dispatch(kim.state.tr.delete(positionOf(kim, "Friday"), positionOf(kim, ".")));
			if (mode === "suggesting") enableSuggestChanges(sam.state, sam.view.dispatch);
			sam.commands.setTextSelection(positionOf(sam, "day"));

			paste(sam, new Map([["text/plain", "Mon"]]));

			expect(markedFirstLine(sam)).toBe(after);
			expect(struck(sam)).toEqual([]);
		},
	);
});

/** What the editor puts on the clipboard, by type. */
type Clipboard = Map<string, string>;

/** Has the member copy or cut what they selected, as the browser asks the editor to, and returns what went on the clipboard. */
function taken(editor: Editor, how: "copy" | "cut"): Clipboard {
	const clipboard: Clipboard = new Map();
	const clipboardData = {
		clearData: () => clipboard.clear(),
		setData: (type: string, value: string) => void clipboard.set(type, value),
	};
	if (how === "copy") fireEvent.copy(editor.view.dom, { clipboardData });
	else fireEvent.cut(editor.view.dom, { clipboardData });
	return clipboard;
}

/** Has the member paste `clipboard` over what they selected, as the browser asks the editor to. */
function paste(editor: Editor, clipboard: Clipboard) {
	fireEvent.paste(editor.view.dom, {
		clipboardData: {
			types: [...clipboard.keys()],
			files: [],
			items: [],
			getData: (type: string) => clipboard.get(type) ?? "",
		},
	});
}

/** Where `words` first start in the document's text. */
function positionOf(editor: Editor, words: string): number {
	let found: number | undefined;
	editor.state.doc.descendants((node, position) => {
		const at = node.text?.indexOf(words) ?? -1;
		if (found === undefined && at >= 0) found = position + at;
		return found === undefined;
	});
	if (found === undefined) throw new Error(`No "${words}" in the document`);
	return found;
}

/** The words that are struck through, each run on its own. */
function struck(editor: Editor): string[] {
	const words: string[] = [];
	editor.state.doc.descendants((node) => {
		if (node.isText && node.marks.some((mark) => mark.type.name === "strike")) {
			words.push(node.text ?? "");
		}
	});
	return words;
}
