import { enableSuggestChanges } from "@handlewithcare/prosemirror-suggest-changes";
import { cssColorIn } from "@sugabots/contracts/css-values";
import { SUGGESTED_MODIFICATION } from "@sugabots/contracts/live-document";
import {
	bodyOf,
	boxAttributesOf,
	FIRST_BOX_IN_SLIDE,
	isSkipped,
	layoutOf,
	SLIDE_BODY,
	setBoxAttributes,
} from "@sugabots/contracts/live-slides";
import { type Frame, SLIDE_HEIGHT, SLIDE_WIDTH } from "@sugabots/contracts/slide-geometry";
import { templateBoxOf } from "@sugabots/contracts/slide-layouts";
import type { Editor } from "@tiptap/core";
import type { Node } from "@tiptap/pm/model";
import { type EditorState, TextSelection, type Transaction } from "@tiptap/pm/state";
import { yUndoPluginKey } from "@tiptap/y-tiptap";
import { describe, expect, it } from "vitest";
import { members, twoMembersIn } from "./deck.test-support.ts";
import {
	addImageBox,
	addSlide,
	addTableBox,
	addTextBox,
	BOX_DELETION_BLOCKED_WORDS,
	type BoxIndex,
	boxDeletionBlocked,
	changeLayout,
	deleteBox,
	type ImageSize,
	moveSlideTo,
	proposedChangeOf,
	removeSlide,
	resetLayout,
	type SlideIndex,
	type SlidePos,
	setBoxFrame,
	setSlideSkipped,
	skipBlocked,
	slideIndexAt,
	slidePoint,
	slidesOf,
	whereFollowedBoxIs,
} from "./deck.ts";
import { followNode } from "./followed-node.ts";
import { asOneSuggestion } from "./suggesting.ts";
import { pendingSuggestions, settlingSuggestion } from "./suggestions.ts";

/** A slide of `layout` holding `boxes`, as a deck's HTML writes it, each box where its layout places it. */
const slide = (layout: string, ...boxes: string[]) =>
	`<section data-slide data-layout="${layout}"><div data-slide-body>${boxes.join("")}</div></section>`;

/** A box for `role` holding `html`. */
const box = (role: string, html: string) => `<div data-slide-box data-role="${role}">${html}</div>`;

const list = (...items: string[]) =>
	`<ul>${items.map((item) => `<li><p>${item}</p></li>`).join("")}</ul>`;

const GOALS = slide(
	"bullets",
	box("title", "<h2>Goals</h2>"),
	box("body", list("Ship on Friday", "Tell support first")),
);
const MEMBERS = slide(
	"columns",
	box("title", "<h2>Members and bots</h2>"),
	box("leftColumn", list("Members type")),
	box("rightColumn", list("Bots suggest")),
);
const DECK = GOALS + MEMBERS;

/** Kim and Sam in one live deck (`twoMembersIn`), `deck` in its HTML, or `DECK` with none given. */
const twoMembers = ({ deck = DECK }: { deck?: string } = {}) => twoMembersIn(deck);

/** `index` as a slide's index, for a slide the test's deck has there, or for a place it has none, as a stale index would be. */
const slideIndex = (index: number) => index as SlideIndex;

/** What each slide's body holds: each box, by the names of its blocks, and its words. */
const boxContentsOf = (deck: Node) =>
	deck.children.map((slide) =>
		bodyOf(slide).children.map(
			(box) => `${box.children.map((block) => block.type.name).join(" ")}: ${box.textContent}`,
		),
	);

/** What each box of the slide at `index` is for. */
const rolesOn = (deck: Node, index: number) =>
	bodyOf(deck.child(index)).children.map((box) => boxAttributesOf(box).role);

/** Where each box of the slide at `index` is. */
const framesOn = (deck: Node, index: number) =>
	bodyOf(deck.child(index)).children.map((box) => boxAttributesOf(box).frame);

/** The words on each slide, in order, whatever holds them. */
const wordsOf = (deck: Node) => deck.children.map((slide) => bodyOf(slide).textContent);

const LAUNCH = slide(
	"bullets",
	box("title", "<h2>Launch</h2>"),
	box("body", list("Brief sales", "Book the room")),
);
const THANKS = slide("title", box("title", "<h2>Thanks</h2>"));
const FOUR = [GOALS, MEMBERS, LAUNCH, THANKS].join("");

/** The title of each slide, in order: the words of its first box. */
const titlesOf = (deck: Node) =>
	deck.children.map((slide) => bodyOf(slide).maybeChild(0)?.textContent ?? "");

/** Where the first box of the slide at `index` starts. */
const firstBoxStart = (deck: Node, index: number) =>
	(slidesOf(deck)[index]?.pos ?? 0) + FIRST_BOX_IN_SLIDE;

/** Where the box at `box` of the slide at `slide` starts, and that box. */
function nthBox(deck: Node, slide: number, box: number) {
	const body = bodyOf(deck.child(slide));
	let at = firstBoxStart(deck, slide);
	for (let index = 0; index < box; index++) at += body.child(index).nodeSize;
	return { at, node: body.child(box) };
}

/** Where the slide at `index`'s title starts: in its first box's first line. */
const titleStart = (deck: Node, index: number) => nthBox(deck, index, 0).at + 2;

/** Where the slide at `index`'s title ends: at the end of its first box's first line. */
const titleEnd = (deck: Node, index: number) => {
	const title = nthBox(deck, index, 0);
	return title.at + (title.node.firstChild?.nodeSize ?? 0);
};

/** Ends the change being recorded for undo, as a moment's pause between two changes does. */
const pause = (editor: Editor) =>
	yUndoPluginKey.getState(editor.state)?.undoManager.stopCapturing();

/** `index` as a box's index, for a box the slide has there. */
const boxIndex = (index: number) => index as BoxIndex;

/** Where the slide at `index` of `deck` starts, which it must have. */
function slideStart(deck: Node, index: number): SlidePos {
	const slide = slidesOf(deck)[index];
	if (!slide) throw new Error(`No slide ${index}`);
	return slide.pos;
}

/** Applies `change` to `editor`, failing the test if the edit is refused. */
function make(editor: Editor, change: (state: EditorState) => Transaction | undefined) {
	const changing = change(editor.state);
	if (!changing) throw new Error("No change");
	editor.view.dispatch(changing);
}

/** Where the bullets layout places a box for `role`. */
function bulletsFrame(role: "title" | "body"): Frame {
	const template = templateBoxOf("bullets", role);
	if (!template) throw new Error(`The bullets layout places no ${role}`);
	return template.frame;
}

describe("a slide's layout, changed", () => {
	it("is suggested as one suggestion: the new layout on the slide, the box that moves drawn anew, and the box it lacks to add", () => {
		const { kim, sam } = twoMembers();
		enableSuggestChanges(kim.state, kim.view.dispatch);

		const change = changeLayout(kim.state, slideIndex(0), "columns");
		if (!change) throw new Error("No change");
		kim.view.dispatch(change);

		const goals = sam.state.doc.child(0);
		expect(goals.attrs.layout).toBe("columns");
		expect(goals.marks.map((mark) => mark.attrs)).toMatchObject([
			{ type: "attr", attrName: "layout", previousValue: "bullets", newValue: "columns" },
		]);
		expect(
			bodyOf(goals).children.map((box) => [
				box.textContent,
				box.marks.map((mark) => mark.type.name),
			]),
		).toEqual([
			["Goals", []],
			["Ship on FridayTell support first", ["modification", "modification"]],
			["", ["insertion"]],
		]);
		expect(rolesOn(sam.state.doc, 0)).toEqual(["title", "leftColumn", "rightColumn"]);
		// One suggestion, which says what it does.
		expect(pendingSuggestions(sam.state.doc)).toMatchObject([
			{
				by: { kind: "member", memberId: members.Kim.id, name: "Kim" },
				slides: { layout: "columns" },
			},
		]);
	});

	it.each([
		["accepted", "accept", "columns", ["title", "leftColumn", "rightColumn"]],
		["undone", "reject", "bullets", ["title", "body"]],
	] as const)(
		"keeps every word once the suggestion is %s, each box for what the layout left it",
		(_, how, layout, roles) => {
			const { kim, sam } = twoMembers();
			enableSuggestChanges(kim.state, kim.view.dispatch);
			const change = changeLayout(kim.state, slideIndex(0), "columns");
			if (!change) throw new Error("No change");
			kim.view.dispatch(change);
			const [suggestion] = pendingSuggestions(sam.state.doc);
			if (!suggestion) throw new Error("No suggestion");

			settlingSuggestion(suggestion.id, how)(sam.state, sam.view.dispatch);

			for (const deck of [sam.state.doc, kim.state.doc]) {
				expect(pendingSuggestions(deck)).toEqual([]);
				expect(deck.child(0).attrs.layout).toBe(layout);
				expect(rolesOn(deck, 0)).toEqual(roles);
				expect(wordsOf(deck)[0]).toBe("GoalsShip on FridayTell support first");
			}
		},
	);

	it("undoes a suggested layout that moves nothing, as a blank one, which only changes the slide's layout", () => {
		const { kim, sam } = twoMembers();
		enableSuggestChanges(kim.state, kim.view.dispatch);
		const change = changeLayout(kim.state, slideIndex(1), "blank");
		if (!change) throw new Error("No change");
		kim.view.dispatch(change);
		expect(sam.state.doc.child(1).attrs.layout).toBe("blank");
		const [suggestion] = pendingSuggestions(sam.state.doc);
		if (!suggestion) throw new Error("No suggestion");

		settlingSuggestion(suggestion.id, "reject")(sam.state, sam.view.dispatch);

		expect(kim.state.doc.child(1).attrs.layout).toBe("columns");
		expect(pendingSuggestions(kim.state.doc)).toEqual([]);
	});

	it("is made at once while editing, moving only what moves", () => {
		const { kim, sam } = twoMembers();
		const title = bodyOf(kim.state.doc.child(1)).child(0);

		const change = changeLayout(kim.state, slideIndex(1), "bullets");
		if (!change) throw new Error("No change");
		kim.view.dispatch(change);

		expect(boxContentsOf(sam.state.doc)[1]).toEqual([
			"heading: Members and bots",
			"bulletList bulletList: Members typeBots suggest",
		]);
		expect(rolesOn(sam.state.doc, 1)).toEqual(["title", "body"]);
		// The title stays the node it was, so someone typing in it keeps what they type.
		expect(bodyOf(kim.state.doc.child(1)).child(0)).toBe(title);
	});

	it("is refused while a suggestion waits in the slide", () => {
		const { kim } = twoMembers();
		enableSuggestChanges(kim.state, kim.view.dispatch);
		kim.view.dispatch(kim.state.tr.insertText(" for launch", titleEnd(kim.state.doc, 0)));

		expect(changeLayout(kim.state, slideIndex(0), "quote")).toBeUndefined();
	});
});

describe("a slide skipped when presenting", () => {
	it("is skipped at once for everyone while editing, keeping all on it, presented again when turned off, and back after one undo", () => {
		const { kim, sam } = twoMembers();
		const words = wordsOf(sam.state.doc);
		pause(kim);
		const before = sam.state.doc.toJSON();

		make(kim, (state) => setSlideSkipped(state, slideIndex(1), true));
		pause(kim);

		expect(sam.state.doc.children.map(isSkipped)).toEqual([false, true]);
		expect(wordsOf(sam.state.doc)).toEqual(words);
		expect(pendingSuggestions(sam.state.doc)).toEqual([]);
		expect(setSlideSkipped(kim.state, slideIndex(1), true)).toBeUndefined();
		kim.commands.undo();
		expect(sam.state.doc.toJSON()).toEqual(before);

		make(sam, (state) => setSlideSkipped(state, slideIndex(0), true));
		make(sam, (state) => setSlideSkipped(state, slideIndex(0), false));
		expect(kim.state.doc.children.map(isSkipped)).toEqual([false, false]);
	});

	it.each([
		["accepted", "accept", [true, false]],
		["undone", "reject", [false, false]],
	] as const)(
		"is a suggestion while suggesting, which holds off another change to it until it is %s",
		(_, how, skipped) => {
			const { kim, sam } = twoMembers();
			enableSuggestChanges(kim.state, kim.view.dispatch);

			make(kim, (state) => setSlideSkipped(state, slideIndex(0), true));

			expect(sam.state.doc.children.map(isSkipped)).toEqual([true, false]);
			const [suggestion, ...others] = pendingSuggestions(sam.state.doc);
			if (!suggestion) throw new Error("No suggestion");
			expect(others).toEqual([]);
			expect(suggestion).toMatchObject({
				by: { kind: "member", memberId: members.Kim.id },
				slides: { skipped: true },
			});
			expect(skipBlocked(sam.state.doc.child(0))).toBe(
				"Accept or undo the suggestion on this slide to change whether it's skipped.",
			);
			expect(setSlideSkipped(sam.state, slideIndex(0), false)).toBeUndefined();

			settlingSuggestion(suggestion.id, how)(sam.state, sam.view.dispatch);

			for (const deck of [sam.state.doc, kim.state.doc]) {
				expect(deck.children.map(isSkipped)).toEqual(skipped);
				expect(pendingSuggestions(deck)).toEqual([]);
			}
			expect(skipBlocked(sam.state.doc.child(0))).toBeUndefined();
		},
	);
});

/** The goals' list moved down. */
const MOVED_LIST: Frame = { ...bulletsFrame("body"), y: 200 };
/** The goals' title made narrower and taller. */
const RESIZED_TITLE: Frame = { ...bulletsFrame("title"), width: 400, height: 60 };

describe("a slide's boxes, moved by hand", () => {
	it("moves only the box moved", () => {
		const { kim, sam } = twoMembers();

		make(kim, (state) => setBoxFrame(state, slideStart(state.doc, 0), boxIndex(1), MOVED_LIST));

		expect(framesOn(sam.state.doc, 0)).toEqual([bulletsFrame("title"), MOVED_LIST]);
	});

	it.each([
		["moved", 1, MOVED_LIST],
		["resized", 0, RESIZED_TITLE],
	] as const)(
		"are %s at once, never as a suggestion, even while the member is suggesting",
		(_, box, frame) => {
			const { kim, sam } = twoMembers();
			enableSuggestChanges(kim.state, kim.view.dispatch);

			make(kim, (state) => setBoxFrame(state, slideStart(state.doc, 0), boxIndex(box), frame));

			expect(framesOn(sam.state.doc, 0)[box]).toEqual(frame);
			expect(pendingSuggestions(sam.state.doc)).toEqual([]);
		},
	);

	it("stretches a shape's outline with its box", () => {
		const arrow = slide(
			"blank",
			'<div data-slide-box style="left: 100px; top: 100px; width: 200px; height: 100px"><svg viewBox="0 0 200 100"><path d="M 0 0 L 200 50 L 0 100 Z" fill="#f59e0b"/></svg><p></p></div>',
		);
		const { kim, sam } = twoMembers({ deck: arrow });

		make(kim, (state) =>
			setBoxFrame(state, slideStart(state.doc, 0), boxIndex(0), {
				x: 100,
				y: 100,
				width: 400,
				height: 50,
			}),
		);

		const shape = boxAttributesOf(bodyOf(sam.state.doc.child(0)).child(0));
		expect(shape.path).toBe("M 0 0 L 400 25 L 0 50 Z");
	});

	it.each([
		["editing", false],
		["suggesting, never as a suggestion", true],
	] as const)(
		"are put back where the slide's layout places them by resetting it while %s, each holding what it held",
		(_, suggests) => {
			const { kim, sam } = twoMembers();
			make(kim, (state) => setBoxFrame(state, slideStart(state.doc, 0), boxIndex(1), MOVED_LIST));
			make(kim, (state) =>
				setBoxFrame(state, slideStart(state.doc, 0), boxIndex(0), RESIZED_TITLE),
			);
			if (suggests) enableSuggestChanges(kim.state, kim.view.dispatch);

			make(kim, (state) => resetLayout(state, slideIndex(0)));

			for (const deck of [sam.state.doc, kim.state.doc]) {
				expect(framesOn(deck, 0)).toEqual([bulletsFrame("title"), bulletsFrame("body")]);
				expect(boxContentsOf(deck)[0]).toEqual([
					"heading: Goals",
					"bulletList: Ship on FridayTell support first",
				]);
			}
			expect(pendingSuggestions(sam.state.doc)).toEqual([]);
			expect(resetLayout(kim.state, slideIndex(0))).toBeUndefined();
		},
	);
});

describe("a box deleted from its slide", () => {
	it("can't be deleted while the member is suggesting, which they are told to turn off", () => {
		const { kim } = twoMembers();
		enableSuggestChanges(kim.state, kim.view.dispatch);

		expect(deleteBox(kim.state, slideStart(kim.state.doc, 0), boxIndex(1))).toBeUndefined();
		const blocked = boxDeletionBlocked(kim.state, nthBox(kim.state.doc, 0, 1).node);
		expect(blocked && BOX_DELETION_BLOCKED_WORDS[blocked]).toBe(
			"Turn off Suggesting to delete a box.",
		);
		expect(bodyOf(kim.state.doc.child(0)).childCount).toBe(2);
	});

	it("can't be deleted while it holds a suggestion, which the member is told to settle, though a box beside it can", () => {
		const { kim, sam } = twoMembers();
		enableSuggestChanges(sam.state, sam.view.dispatch);
		// At the start of the list's first line: past the box's, the list's and the item's starts.
		sam.view.dispatch(sam.state.tr.insertText("Soon: ", nthBox(sam.state.doc, 0, 1).at + 4));

		expect(deleteBox(kim.state, slideStart(kim.state.doc, 0), boxIndex(1))).toBeUndefined();
		const blocked = boxDeletionBlocked(kim.state, nthBox(kim.state.doc, 0, 1).node);
		expect(blocked && BOX_DELETION_BLOCKED_WORDS[blocked]).toBe(
			"Accept or undo the suggestions in this box to delete it.",
		);
		expect(deleteBox(kim.state, slideStart(kim.state.doc, 0), boxIndex(0))).toBeDefined();
	});

	it("is back, holding what it held, after one undo, which leaves the edit made before it", () => {
		const { kim, sam } = twoMembers({ deck: FOUR });
		pause(kim);
		kim.view.dispatch(kim.state.tr.insertText("Our ", titleStart(kim.state.doc, 3)));
		pause(kim);
		const edited = sam.state.doc.toJSON();
		make(kim, (state) => deleteBox(state, slideStart(state.doc, 0), boxIndex(1)));
		pause(kim);
		expect(boxContentsOf(sam.state.doc)[0]).toEqual(["heading: Goals"]);

		kim.commands.undo();

		expect(sam.state.doc.toJSON()).toEqual(edited);
		expect(kim.state.doc.toJSON()).toEqual(edited);
	});
});

/** An image a member adds, as it is once kept for the deck, and how big it is in its own pixels. */
const CHART = { src: "/files/deck/images/chart.png", alt: "Sales chart" };
const chartSized = (naturalSize: ImageSize | undefined) => ({
	...CHART,
	naturalSize,
});

/** Whether any of `one` lies under `other`. */
const framesOverlap = (one: Frame, other: Frame) =>
	one.x < other.x + other.width &&
	other.x < one.x + one.width &&
	one.y < other.y + other.height &&
	other.y < one.y + one.height;

/** The first place text can go in the box at `box` of the slide at `slide`. */
const firstTextIn = (deck: Node, slide: number, box: number) =>
	TextSelection.near(deck.resolve(nthBox(deck, slide, box).at + 1)).from;

describe("a box added to a slide by hand", () => {
	it("holding text, goes in the slide's middle with no place said, and with its top left corner at the place said, kept on the slide", () => {
		const { kim } = twoMembers({ deck: THANKS });

		make(kim, (state) => addTextBox(state, slideStart(state.doc, 0), undefined));
		make(kim, (state) => addTextBox(state, slideStart(state.doc, 0), slidePoint(100.4, 50)));
		make(kim, (state) =>
			addTextBox(state, slideStart(state.doc, 0), slidePoint(SLIDE_WIDTH, SLIDE_HEIGHT)),
		);

		const [middle, placed, inCorner] = framesOn(kim.state.doc, 0).slice(1);
		if (!middle || !placed || !inCorner) throw new Error("Not every box was added");
		expect(middle.x + middle.width / 2).toBe(SLIDE_WIDTH / 2);
		expect(middle.y + middle.height / 2).toBe(SLIDE_HEIGHT / 2);
		expect(placed).toMatchObject({ x: 100, y: 50 });
		expect(inCorner).toMatchObject({
			x: SLIDE_WIDTH - inCorner.width,
			y: SLIDE_HEIGHT - inCorner.height,
		});
	});

	it("holding text, then another holding a table, both with no place said, puts the second clear of the first", () => {
		const { kim } = twoMembers({ deck: THANKS });

		make(kim, (state) => addTextBox(state, slideStart(state.doc, 0), undefined));
		make(kim, (state) => addTableBox(state, slideStart(state.doc, 0), undefined));

		const [earlier, later] = framesOn(kim.state.doc, 0).slice(1);
		if (!earlier || !later) throw new Error("Not every box was added");
		expect(framesOverlap(earlier, later)).toBe(false);
	});

	it("holding a table starts it as the Table layout's box does, with the caret in its first cell", () => {
		const { kim, sam } = twoMembers();

		make(kim, (state) => addTableBox(state, slideStart(state.doc, 0), undefined));
		kim.view.dispatch(kim.state.tr.insertText("Quarter"));

		const added = nthBox(sam.state.doc, 0, 2).node;
		expect(boxAttributesOf(added).role).toBeNull();
		const [table, ...others] = added.children;
		expect(others).toEqual([]);
		expect(
			table?.children.map((row) => row.children.map((cell) => [cell.type.name, cell.textContent])),
		).toEqual([
			[
				["tableHeader", "Quarter"],
				["tableHeader", ""],
				["tableHeader", ""],
			],
			[
				["tableCell", ""],
				["tableCell", ""],
				["tableCell", ""],
			],
			[
				["tableCell", ""],
				["tableCell", ""],
				["tableCell", ""],
			],
		]);
	});

	it("holding an image is a box for an image whose only line holds only the image, leaving the caret where it was", () => {
		const { kim, sam } = twoMembers();
		const caret = titleEnd(kim.state.doc, 0);
		kim.view.dispatch(kim.state.tr.setSelection(TextSelection.create(kim.state.doc, caret)));

		make(kim, (state) =>
			addImageBox(state, slideStart(state.doc, 0), undefined, chartSized(undefined)),
		);

		const added = nthBox(sam.state.doc, 0, 2).node;
		expect(boxAttributesOf(added).role).toBe("image");
		const [line, ...others] = added.toJSON().content;
		expect(others).toEqual([]);
		expect(line).toMatchObject({ type: "paragraph", content: [{ type: "image", attrs: CHART }] });
		expect(line.content).toHaveLength(1);
		expect(kim.state.selection.from).toBe(caret);
	});

	it.each([
		[
			"a large image smaller, to fit half the slide each way, in its proportions",
			2000,
			1000,
			480,
			240,
		],
		["a tall image smaller, to fit half the slide's height", 600, 1200, 135, 270],
		["a tiny image larger, so it can be seen and taken hold of", 16, 16, 48, 48],
		[
			"a long, thin image in its proportions, though its shorter side is then under the least",
			1000,
			50,
			480,
			24,
		],
	] as const)("frames %s", (_, naturalWidth, naturalHeight, width, height) => {
		const { kim } = twoMembers({ deck: THANKS });

		make(kim, (state) =>
			addImageBox(
				state,
				slideStart(state.doc, 0),
				slidePoint(0, 0),
				chartSized({ width: naturalWidth, height: naturalHeight }),
			),
		);

		expect(framesOn(kim.state.doc, 0)[1]).toMatchObject({ width, height });
	});

	it("frames an image with no size of its own, as a drawing may have, 4 by 3", () => {
		const { kim } = twoMembers({ deck: THANKS });

		make(kim, (state) =>
			addImageBox(state, slideStart(state.doc, 0), slidePoint(0, 0), chartSized(undefined)),
		);

		const frame = framesOn(kim.state.doc, 0)[1];
		expect(frame && frame.width / frame.height).toBe(4 / 3);
	});
});

describe("a box added to a slide by hand, deleted while the member suggests", () => {
	it.each([
		["text", addTextBox],
		["a table", addTableBox],
	] as const)(
		"holding %s, is deleted at once, for everybody, by any member, while it is empty",
		(_, add) => {
			const { kim, sam } = twoMembers();
			for (const editor of [kim, sam]) enableSuggestChanges(editor.state, editor.view.dispatch);
			make(sam, (state) => add(state, slideStart(state.doc, 0), undefined));

			make(kim, (state) => deleteBox(state, slideStart(state.doc, 0), boxIndex(2)));

			expect(bodyOf(sam.state.doc.child(0)).childCount).toBe(2);
			expect(pendingSuggestions(sam.state.doc)).toEqual([]);
		},
	);

	/** Changes another member makes to the table Kim added to the first slide, the third box on it. */
	const OTHERS_CHANGES: [string, (state: EditorState) => Transaction][] = [
		["they type in it", (state) => state.tr.insertText("Q1", firstTextIn(state.doc, 0, 2))],
		[
			"they fill it",
			(state) =>
				setBoxAttributes(state.tr, nthBox(state.doc, 0, 2).at, {
					fill: cssColorIn("#f59e0b"),
				}),
		],
	];

	it.each(OTHERS_CHANGES)(
		"holding a table, can't be deleted once it isn't empty, as when another member %s",
		(_, change) => {
			const { kim, sam } = twoMembers();
			make(kim, (state) => addTableBox(state, slideStart(state.doc, 0), undefined));
			make(sam, change);
			enableSuggestChanges(kim.state, kim.view.dispatch);

			expect(deleteBox(kim.state, slideStart(kim.state.doc, 0), boxIndex(2))).toBeUndefined();
			expect(boxDeletionBlocked(kim.state, nthBox(kim.state.doc, 0, 2).node)).toBe("suggesting");
		},
	);

	it("holding an image, can't be deleted, and is taken back whole by one undo instead", () => {
		const { kim, sam } = twoMembers();
		enableSuggestChanges(kim.state, kim.view.dispatch);
		const before = sam.state.doc.toJSON();
		pause(kim);
		make(kim, (state) =>
			addImageBox(state, slideStart(state.doc, 0), undefined, chartSized(undefined)),
		);
		pause(kim);
		expect(boxDeletionBlocked(kim.state, nthBox(kim.state.doc, 0, 2).node)).toBe("suggesting");
		expect(deleteBox(kim.state, slideStart(kim.state.doc, 0), boxIndex(2))).toBeUndefined();

		kim.commands.undo();

		expect(sam.state.doc.toJSON()).toEqual(before);
		expect(kim.state.doc.toJSON()).toEqual(before);
	});
});

describe("a box that draws nothing, deleted while the member suggests", () => {
	/** A deck of one slide, holding one box, unpainted and for nothing in particular, that holds `html`. */
	const deckWithBoxHolding = (html: string) => slide("blank", `<div data-slide-box>${html}</div>`);

	it("is deleted at once, for everybody, while it holds only empty lines", () => {
		const { kim, sam } = twoMembers({ deck: deckWithBoxHolding("<p></p><p></p>") });
		enableSuggestChanges(kim.state, kim.view.dispatch);

		make(kim, (state) => deleteBox(state, slideStart(state.doc, 0), boxIndex(0)));

		expect(bodyOf(sam.state.doc.child(0)).childCount).toBe(0);
		expect(pendingSuggestions(sam.state.doc)).toEqual([]);
	});

	it.each([
		["an empty bulleted list, whose bullet shows", "<ul><li><p></p></li></ul>"],
		[
			"a table with an empty bulleted list in a cell",
			"<table><tr><td><ul><li><p></p></li></ul></td><td><p></p></td></tr></table>",
		],
	])("can't be deleted while it holds %s", (_, html) => {
		const { kim } = twoMembers({ deck: deckWithBoxHolding(html) });
		enableSuggestChanges(kim.state, kim.view.dispatch);

		expect(deleteBox(kim.state, slideStart(kim.state.doc, 0), boxIndex(0))).toBeUndefined();
		expect(boxDeletionBlocked(kim.state, nthBox(kim.state.doc, 0, 0).node)).toBe("suggesting");
	});
});

describe("the caret, when the box it is in is deleted", () => {
	/** Puts `editor`'s caret at the start of the box at `box` of the slide at `slide`. */
	function caretIn(editor: Editor, slide: number, box: number) {
		const { at } = nthBox(editor.state.doc, slide, box);
		editor.view.dispatch(
			editor.state.tr.setSelection(TextSelection.near(editor.state.doc.resolve(at + 1))),
		);
	}

	/**
	 * The places of the slide and of the box the caret is in. The box is
	 * `undefined` outside the slide's boxes, as in its notes.
	 */
	function whereCaretIs(editor: Editor) {
		const { $from } = editor.state.selection;
		const inBox = $from.depth >= 3 && $from.node(2).type.name === SLIDE_BODY;
		return { slide: $from.index(0), box: inBox ? $from.index(2) : undefined };
	}

	it("moves on to the next box of its slide", () => {
		const { kim } = twoMembers();
		caretIn(kim, 1, 0);

		make(kim, (state) => deleteBox(state, slideStart(state.doc, 1), boxIndex(0)));

		expect(titlesOf(kim.state.doc)[1]).toBe("Members type");
		expect(whereCaretIs(kim)).toEqual({ slide: 1, box: 0 });
	});

	it("moves back to the box before it when it was its slide's last", () => {
		const { kim } = twoMembers();
		caretIn(kim, 1, 2);

		make(kim, (state) => deleteBox(state, slideStart(state.doc, 1), boxIndex(2)));

		expect(whereCaretIs(kim)).toEqual({ slide: 1, box: 1 });
	});

	it("moves to the slide's notes when it was the last box on its slide", () => {
		const { kim } = twoMembers();
		make(kim, (state) => deleteBox(state, slideStart(state.doc, 0), boxIndex(0)));
		caretIn(kim, 0, 0);

		make(kim, (state) => deleteBox(state, slideStart(state.doc, 0), boxIndex(0)));

		expect(bodyOf(kim.state.doc.child(0)).childCount).toBe(0);
		expect(whereCaretIs(kim)).toEqual({ slide: 0, box: undefined });
	});
});

describe("a box moved by one member while another types in it", () => {
	it.each([
		["once the move has reached the one typing", false],
		["when neither has what the other did yet", true],
	] as const)("keeps both the move and the typing, %s", (_, atOnce) => {
		const { kim, sam, apart } = twoMembers();
		const moveAndType = () => {
			make(kim, (state) =>
				setBoxFrame(state, slideStart(state.doc, 0), boxIndex(0), RESIZED_TITLE),
			);
			sam.view.dispatch(sam.state.tr.insertText(" for launch", titleEnd(sam.state.doc, 0)));
		};

		if (atOnce) apart(moveAndType);
		else moveAndType();

		for (const deck of [kim.state.doc, sam.state.doc]) {
			expect(framesOn(deck, 0)[0]).toEqual(RESIZED_TITLE);
			expect(titlesOf(deck)[0]).toBe("Goals for launch");
		}
	});
});

describe("a suggestion across several slides, settled while a layout suggested between them waits", () => {
	/**
	 * Kim suggests laying slide 2 out in two columns. Then Sam suggests, as one
	 * suggestion, a word more on the titles of slides 1 and 3, so it reaches
	 * from before slide 2 to after it.
	 */
	function layoutBetween() {
		const { kim, sam } = twoMembers({ deck: [GOALS, LAUNCH, MEMBERS].join("") });
		enableSuggestChanges(kim.state, kim.view.dispatch);
		const layout = changeLayout(kim.state, slideIndex(1), "columns");
		if (!layout) throw new Error("No change");
		kim.view.dispatch(layout);
		enableSuggestChanges(sam.state, sam.view.dispatch);
		const titles = sam.state.tr
			.insertText(" now", titleEnd(sam.state.doc, 2))
			.insertText(" now", titleEnd(sam.state.doc, 0));
		sam.view.dispatch(asOneSuggestion(titles));
		return { kim, sam };
	}

	/** What slide 2's body holds once its layout is settled, by the layout it is left with. */
	const LAUNCH_BOXES = {
		columns: ["heading: Launch", "bulletList: Brief salesBook the room", "paragraph: "],
		bullets: ["heading: Launch", "bulletList: Brief salesBook the room"],
	};

	it.each([
		["accept", "accept", "columns"],
		["accept", "reject", "bullets"],
		["reject", "accept", "columns"],
		["reject", "reject", "bullets"],
	] as const)(
		"leaves the layout waiting whole when the one across slides is %sed, to be %sed as it should be",
		(across, then, layout) => {
			const { kim, sam } = layoutBetween();
			const launch = slidesOf(kim.state.doc)[1];
			const spanning = pendingSuggestions(kim.state.doc).find(({ by }) => by?.name === "Sam");
			if (!launch || !spanning) throw new Error("No slide 2, or no suggestion across it");
			expect(spanning.from).toBeLessThan(launch.pos);
			expect(spanning.to).toBeGreaterThan(launch.pos + launch.node.nodeSize);

			settlingSuggestion(spanning.id, across)(kim.state, kim.view.dispatch);

			for (const deck of [kim.state.doc, sam.state.doc]) {
				expect(deck.child(1).toJSON()).toEqual(launch.node.toJSON());
				expect(pendingSuggestions(deck)).toMatchObject([
					{ by: { name: "Kim" }, slides: { layout: "columns" } },
				]);
			}

			const [waiting] = pendingSuggestions(sam.state.doc);
			if (!waiting) throw new Error("No suggestion");
			settlingSuggestion(waiting.id, then)(sam.state, sam.view.dispatch);

			for (const deck of [kim.state.doc, sam.state.doc]) {
				expect(pendingSuggestions(deck)).toEqual([]);
				expect(deck.child(1).attrs.layout).toBe(layout);
				expect(boxContentsOf(deck)[1]).toEqual(LAUNCH_BOXES[layout]);
				expect(layoutOf(deck.child(1))).toBe(layout);
			}
		},
	);
});

describe("a deck's slides, moved and removed", () => {
	it("moves a slide and undoes the move in one step, keeping what it holds", () => {
		const { kim, sam } = twoMembers();
		const original = wordsOf(sam.state.doc);
		pause(kim);

		const move = moveSlideTo(kim.state, slideIndex(0), slideIndex(1));
		if (!move) throw new Error("No move");
		kim.view.dispatch(move);

		expect(wordsOf(sam.state.doc)).toEqual([
			"Members and botsMembers typeBots suggest",
			"GoalsShip on FridayTell support first",
		]);
		expect(moveSlideTo(kim.state, slideIndex(1), slideIndex(2))).toBeUndefined();
		expect(moveSlideTo(kim.state, slideIndex(1), slideIndex(1))).toBeUndefined();
		kim.commands.undo();
		expect(wordsOf(sam.state.doc)).toEqual(original);
	});

	it.each([
		["later", 0, 2, ["Members and bots", "Launch", "Goals", "Thanks"]],
		["earlier", 3, 1, ["Goals", "Thanks", "Members and bots", "Launch"]],
	] as const)(
		"moves a slide several places %s in one change, keeping the caret in it",
		(_, from, to, titles) => {
			const { kim, sam } = twoMembers({ deck: FOUR });
			const words = wordsOf(kim.state.doc);

			const move = moveSlideTo(kim.state, slideIndex(from), slideIndex(to));
			if (!move) throw new Error("No move");
			kim.view.dispatch(move);

			expect(titlesOf(sam.state.doc)).toEqual(titles);
			expect(wordsOf(sam.state.doc).sort()).toEqual(words.sort());
			expect(slideIndexAt(kim.state.doc, kim.state.selection.from)).toBe(to);
		},
	);

	it("never removes a deck's last slide", () => {
		const { kim } = twoMembers();

		const removal = removeSlide(kim.state, slideIndex(0));
		if (!removal) throw new Error("No removal");
		kim.view.dispatch(removal);

		expect(kim.state.doc.childCount).toBe(1);
		expect(removeSlide(kim.state, slideIndex(0))).toBeUndefined();
	});
});

describe("moving or deleting a slide with other members editing", () => {
	it("leaves the slide in place for the other member to edit while a member suggests", () => {
		const { kim, sam } = twoMembers({ deck: FOUR });
		enableSuggestChanges(kim.state, kim.view.dispatch);
		const move = moveSlideTo(kim.state, slideIndex(0), slideIndex(2));
		if (move) kim.view.dispatch(move);

		sam.view.dispatch(sam.state.tr.insertText(" revised", titleEnd(sam.state.doc, 0)));

		expect(titlesOf(kim.state.doc)).toEqual([
			"Goals revised",
			"Members and bots",
			"Launch",
			"Thanks",
		]);
		expect(pendingSuggestions(sam.state.doc)).toEqual([]);
	});

	it.each(["Editing", "Suggesting"])(
		"in %s mode leaves a slide with another member's pending words where they can be reviewed",
		(mode) => {
			const { kim, sam } = twoMembers({ deck: FOUR });
			enableSuggestChanges(sam.state, sam.view.dispatch);
			sam.view.dispatch(sam.state.tr.insertText(" too", titleEnd(sam.state.doc, 1)));
			if (mode === "Suggesting") enableSuggestChanges(kim.state, kim.view.dispatch);

			expect(moveSlideTo(kim.state, slideIndex(1), slideIndex(3))).toBeUndefined();
			expect(removeSlide(kim.state, slideIndex(1))).toBeUndefined();
			const [words] = pendingSuggestions(kim.state.doc);
			if (!words) throw new Error("No suggested words");
			settlingSuggestion(words.id, "accept")(kim.state, kim.view.dispatch);

			expect(titlesOf(sam.state.doc)).toEqual([
				"Goals",
				"Members and bots too",
				"Launch",
				"Thanks",
			]);
		},
	);

	it.each(["adding", "removing"] as const)(
		"moves a different slide beside a slide another member is %s, leaving their suggestion to settle",
		(proposal) => {
			const { kim, sam } = twoMembers({ deck: FOUR });
			enableSuggestChanges(sam.state, sam.view.dispatch);
			if (proposal === "adding") {
				sam.view.dispatch(addSlide(sam.state, slideIndex(0), "title"));
			} else {
				make(sam, (state) => removeSlide(state, slideIndex(1)));
			}
			const [suggestion] = pendingSuggestions(kim.state.doc);
			if (!suggestion) throw new Error("No slide suggestion");

			expect(removeSlide(kim.state, slideIndex(1))).toBeUndefined();
			expect(moveSlideTo(kim.state, slideIndex(1), slideIndex(0))).toBeUndefined();
			const launch = titlesOf(kim.state.doc).indexOf("Launch");
			make(kim, (state) => moveSlideTo(state, slideIndex(launch), slideIndex(1)));

			expect(titlesOf(sam.state.doc)[1]).toBe("Launch");
			expect(proposedChangeOf(sam.state.doc.child(2))).toBe(proposal);
			expect(slideIndexAt(kim.state.doc, kim.state.selection.from)).toBe(1);
			settlingSuggestion(suggestion.id, proposal === "adding" ? "reject" : "accept")(
				sam.state,
				sam.view.dispatch,
			);

			expect(titlesOf(kim.state.doc)).toEqual(
				proposal === "adding"
					? ["Goals", "Launch", "Members and bots", "Thanks"]
					: ["Goals", "Launch", "Thanks"],
			);
			expect(pendingSuggestions(kim.state.doc)).toEqual([]);
		},
	);
});

describe("a member's own suggestion, undone and redone", () => {
	const SUGGESTIONS: [string, (state: EditorState) => Transaction | undefined][] = [
		["typing", (state) => state.tr.insertText(" now", titleEnd(state.doc, 0))],
		["adding a slide", (state) => addSlide(state, slideIndex(0), "title")],
		["removing a slide", (state) => removeSlide(state, slideIndex(1))],
		["changing a slide's layout", (state) => changeLayout(state, slideIndex(0), "columns")],
	];

	it.each(SUGGESTIONS)(
		"takes back %s whole with one undo, leaving the edit made before it, and brings it back with one redo",
		(_, suggest) => {
			const { kim, sam } = twoMembers({ deck: FOUR });
			pause(kim);
			kim.view.dispatch(kim.state.tr.insertText("Our ", titleStart(kim.state.doc, 3)));
			pause(kim);
			const edited = sam.state.doc.toJSON();
			enableSuggestChanges(kim.state, kim.view.dispatch);
			make(kim, suggest);
			pause(kim);
			const suggested = sam.state.doc.toJSON();
			expect(pendingSuggestions(sam.state.doc)).toHaveLength(1);

			kim.commands.undo();

			expect(sam.state.doc.toJSON()).toEqual(edited);
			expect(kim.state.doc.toJSON()).toEqual(edited);

			kim.commands.redo();

			expect(sam.state.doc.toJSON()).toEqual(suggested);
			expect(pendingSuggestions(kim.state.doc)).toHaveLength(1);
		},
	);

	it.each(SUGGESTIONS)(
		"leaves somebody else's suggestion when the member undoes %s of their own",
		(_, suggest) => {
			const { kim, sam } = twoMembers({ deck: FOUR });
			pause(kim);
			for (const editor of [kim, sam]) enableSuggestChanges(editor.state, editor.view.dispatch);
			sam.view.dispatch(sam.state.tr.insertText(" too", titleEnd(sam.state.doc, 3)));
			const samsOnly = kim.state.doc.toJSON();
			make(kim, suggest);
			pause(kim);

			kim.commands.undo();

			expect(kim.state.doc.toJSON()).toEqual(samsOnly);
			expect(pendingSuggestions(sam.state.doc)).toMatchObject([{ by: { name: "Sam" } }]);
		},
	);
});

describe("slides added or removed as suggestions one beside another", () => {
	/** Adds a slide after the slide at `step`, as the first or second of two changes. */
	const ADD_A_SLIDE = (state: EditorState, step: number) =>
		addSlide(state, slideIndex(step), "title");
	/** Removes the slide after the one at `step`, as the first or second of two changes. */
	const REMOVE_A_SLIDE = (state: EditorState, step: number) =>
		removeSlide(state, slideIndex(step + 1));

	it.each([
		[
			"added",
			"earlier",
			"accept",
			ADD_A_SLIDE,
			["Goals", "", "", "Members and bots", "Launch", "Thanks"],
		],
		[
			"added",
			"later",
			"accept",
			ADD_A_SLIDE,
			["Goals", "", "", "Members and bots", "Launch", "Thanks"],
		],
		[
			"added",
			"earlier",
			"reject",
			ADD_A_SLIDE,
			["Goals", "", "Members and bots", "Launch", "Thanks"],
		],
		[
			"added",
			"later",
			"reject",
			ADD_A_SLIDE,
			["Goals", "", "Members and bots", "Launch", "Thanks"],
		],
		["removed", "earlier", "accept", REMOVE_A_SLIDE, ["Goals", "Launch", "Thanks"]],
		["removed", "later", "accept", REMOVE_A_SLIDE, ["Goals", "Members and bots", "Thanks"]],
		[
			"removed",
			"earlier",
			"reject",
			REMOVE_A_SLIDE,
			["Goals", "Members and bots", "Launch", "Thanks"],
		],
		[
			"removed",
			"later",
			"reject",
			REMOVE_A_SLIDE,
			["Goals", "Members and bots", "Launch", "Thanks"],
		],
	] as const)(
		"are a suggestion each when %s, so settling the %s with %s leaves the other waiting",
		(_, which, how, change, titles) => {
			const { kim, sam } = twoMembers({ deck: FOUR });
			enableSuggestChanges(kim.state, kim.view.dispatch);
			for (const step of [0, 1]) {
				const changing = change(kim.state, step);
				if (!changing) throw new Error("No change");
				kim.view.dispatch(changing);
			}
			const pending = pendingSuggestions(sam.state.doc);
			expect(pending).toHaveLength(2);
			const settling = pending[which === "earlier" ? 0 : 1];
			if (!settling) throw new Error("No suggestion");

			settlingSuggestion(settling.id, how)(sam.state, sam.view.dispatch);

			expect(titlesOf(sam.state.doc)).toEqual(titles);
			expect(pendingSuggestions(sam.state.doc)).toHaveLength(1);
		},
	);
});

describe("a slide added just before another member's proposed removal", () => {
	function withProposedRemoval() {
		const { kim, sam } = twoMembers({ deck: FOUR });
		enableSuggestChanges(sam.state, sam.view.dispatch);
		make(sam, (state) => removeSlide(state, slideIndex(1)));
		return { kim, sam };
	}

	it("adds the slide immediately in Editing and leaves the removal for review", () => {
		const { kim, sam } = withProposedRemoval();
		kim.view.dispatch(addSlide(kim.state, slideIndex(0), "title"));

		expect(titlesOf(sam.state.doc)).toEqual(["Goals", "", "Members and bots", "Launch", "Thanks"]);
		expect(proposedChangeOf(sam.state.doc.child(2))).toBe("removing");
		expect(pendingSuggestions(sam.state.doc)).toMatchObject([{ by: { name: "Sam" } }]);
		expect(slideIndexAt(kim.state.doc, kim.state.selection.from)).toBe(1);
	});

	it.each([
		["Kim", "accept", ["Goals", "", "Members and bots", "Launch", "Thanks"], "Sam"],
		["Kim", "reject", ["Goals", "Members and bots", "Launch", "Thanks"], "Sam"],
		["Sam", "accept", ["Goals", "", "Launch", "Thanks"], "Kim"],
		["Sam", "reject", ["Goals", "", "Members and bots", "Launch", "Thanks"], "Kim"],
	] as const)(
		"settles %s's change with %s and leaves the other pending",
		(who, how, titles, remaining) => {
			const { kim, sam } = withProposedRemoval();
			enableSuggestChanges(kim.state, kim.view.dispatch);
			kim.view.dispatch(addSlide(kim.state, slideIndex(0), "title"));
			const toSettle = pendingSuggestions(sam.state.doc).find(({ by }) => by?.name === who);
			if (!toSettle) throw new Error("No slide suggestion");

			settlingSuggestion(toSettle.id, how)(sam.state, sam.view.dispatch);

			expect(titlesOf(kim.state.doc)).toEqual(titles);
			expect(pendingSuggestions(kim.state.doc)).toMatchObject([{ by: { name: remaining } }]);
		},
	);
});

describe("a box followed through another member's changes", () => {
	it("keeps its slide as another slide moves and disappears when its own slide is deleted", () => {
		const { kim, sam } = twoMembers({ deck: FOUR });
		const box = followNode(kim.state, nthBox(kim.state.doc, 2, 0).at);
		if (!box) throw new Error("No title box on Launch");

		make(sam, (state) => moveSlideTo(state, slideIndex(0), slideIndex(3)));
		expect(whereFollowedBoxIs(kim.state.doc, box)).toBe(nthBox(kim.state.doc, 1, 0).at);
		expect(nthBox(kim.state.doc, 1, 0).node.textContent).toBe("Launch");

		make(sam, (state) => removeSlide(state, slideIndex(1)));
		expect(whereFollowedBoxIs(kim.state.doc, box)).toBeUndefined();
	});

	it("finds the same box when a remote layout suggestion gives it a node mark", () => {
		const { kim, sam } = twoMembers();
		const box = followNode(kim.state, nthBox(kim.state.doc, 1, 1).at);
		if (!box) throw new Error("No left column");

		enableSuggestChanges(sam.state, sam.view.dispatch);
		sam.view.dispatch(
			sam.state.tr.setNodeAttribute(nthBox(sam.state.doc, 1, 1).at, "role", "body"),
		);

		const marked = nthBox(kim.state.doc, 1, 1);
		expect(marked.node.marks.map((mark) => mark.type.name)).toContain(SUGGESTED_MODIFICATION);
		expect(whereFollowedBoxIs(kim.state.doc, box)).toBe(marked.at);
	});
});
