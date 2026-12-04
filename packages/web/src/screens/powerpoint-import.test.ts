import { enableSuggestChanges } from "@handlewithcare/prosemirror-suggest-changes";
import { MARKDOWN_FILE_KIND, MAX_FILE_IMAGES_BYTES } from "@sugabots/contracts";
import { FileImageNotOfType, FileImagesFull } from "@sugabots/contracts/errors/files";
import { failureForError } from "@sugabots/contracts/http";
import { liveDocumentExtensions } from "@sugabots/contracts/live-document";
import { liveDocumentSchema, markdownOfDocument } from "@sugabots/contracts/live-document-text";
import {
	backgroundOf,
	bodyOf,
	boxAttributesOf,
	isSkipped,
	layoutOf,
} from "@sugabots/contracts/live-slides";
import { TEXT_STYLE } from "@sugabots/contracts/slide-text-style";
import { type DomainError, toPublicError } from "@sugabots/errors";
import { Editor, type JSONContent } from "@tiptap/core";
import type { Node } from "@tiptap/pm/model";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { ImageNotKept, type KeepableImage } from "@/lib/file-import.ts";
import {
	deckFromPowerPoint,
	importPowerPointFile,
	MAX_IMPORTED_SLIDES,
} from "@/lib/powerpoint-import.ts";
import { SUGGESTING_CORE_EXTENSIONS, suggestingAs } from "@/lib/suggesting.ts";
import { pendingSuggestions, settlingSuggestion } from "@/lib/suggestions.ts";
import {
	hidingTestFile,
	powerPointImportTestFile,
	powerPointSvgTestFile,
	TEST_LINK,
	TEST_OTHER_SVG,
	TEST_PICTURE,
	TEST_SVG,
	TEST_SVG_ALONE,
	TEST_SVG_PNG,
} from "./powerpoint-import-test-file.test-support.ts";
import { png } from "./word-import-test-file.test-support.ts";

/*
 * What a PowerPoint file's import keeps: each slide as the file draws it, a
 * box for each thing on it, where the file puts it, with its words, lists,
 * tables, pictures and shapes, and its notes, and what it counts as left out.
 * A box's words are read back as a document's markdown, their styles apart.
 */

// The app is bundled with pptxtojson's ES module, which Vite takes by its
// `module` field. Node, which the tests run in, takes its UMD build by `main`,
// whose exports it can't find by name.
vi.mock("pptxtojson", () => import("pptxtojson/dist/index.js"));

const schema = liveDocumentSchema("slides");

/** Imports `file`, keeping each image at an address of its own, numbered in the order it was kept. */
async function imported(file: ArrayBuffer) {
	const kept: KeepableImage[] = [];
	const result = await deckFromPowerPoint(file, schema, async (image) => {
		kept.push(image);
		return `/images/${kept.length}`;
	});
	return { ...result, kept };
}

/** The boxes on the slide at `index` of `deck`. */
const boxesOn = (deck: Node, index: number) => bodyOf(deck.child(index)).children;

/** `content` without the text styles a document has no place for. */
function withoutTextStyles(content: JSONContent): JSONContent {
	return {
		...content,
		marks: content.marks?.filter((mark) => mark.type !== TEXT_STYLE),
		content: content.content?.map(withoutTextStyles),
	};
}

/** What `holder`, a box or a slide's notes, holds, as a document's markdown. */
const markdownOf = (holder: Node) =>
	markdownOfDocument(
		liveDocumentSchema(MARKDOWN_FILE_KIND).nodeFromJSON(
			withoutTextStyles({ type: "doc", content: holder.toJSON().content }),
		),
	);

/** How the text of the first line of `box` looks. */
const textStyleOf = (box: Node) =>
	box.firstChild?.firstChild?.marks.find((mark) => mark.type.name === TEXT_STYLE)?.attrs;

describe("importing a PowerPoint file", () => {
	let deck: Awaited<ReturnType<typeof imported>>;
	let file: File;
	beforeAll(async () => {
		const bytes = await powerPointImportTestFile();
		file = new File([bytes], "review.pptx");
		deck = await imported(bytes);
	});

	it.each(["accept", "reject"] as const)(
		"can %s the entire import as one suggestion",
		async (decision) => {
			const original = { type: deck.deck.type.name, content: [deck.deck.child(0).toJSON()] };
			const editor = new Editor({
				content: original,
				enableCoreExtensions: SUGGESTING_CORE_EXTENSIONS,
				extensions: [
					...liveDocumentExtensions({ kind: "slides", undo: false }),
					suggestingAs(() => ({ id: "kim", name: "Kim" })),
				],
			});
			try {
				enableSuggestChanges(editor.state, editor.view.dispatch);
				await importPowerPointFile(
					editor,
					file,
					async () => "/images/1",
					new AbortController().signal,
				);

				const suggestions = pendingSuggestions(editor.state.doc);
				expect(suggestions).toHaveLength(1);
				const [replacement] = suggestions;
				if (!replacement) throw new Error("Missing import suggestion");
				settlingSuggestion(replacement.id, decision)(editor.state, editor.view.dispatch);
				expect(editor.getJSON()).toEqual(decision === "accept" ? deck.deck.toJSON() : original);
			} finally {
				editor.destroy();
			}
		},
	);

	it("makes a slide of each of the file's, in order, each of no layout, on the file's colour", () => {
		expect(deck.deck.childCount).toBe(10);
		for (const slide of deck.deck.children) {
			expect(layoutOf(slide)).toBe("blank");
			expect(backgroundOf(slide)).toBe("#FFFFFF");
		}
	});

	it("keeps each text box where the file puts it, its words in their colour, size, font and alignment, and the notes a paragraph a line", () => {
		const [title, subtitle] = boxesOn(deck.deck, 0);
		if (!title || !subtitle) throw new Error("The title slide lost a box");

		expect(boxAttributesOf(title)).toEqual({
			role: null,
			frame: { x: 72, y: 172.8, width: 813.6, height: 86.4 },
			fill: null,
			stroke: null,
			path: null,
			verticalAlign: "middle",
			padding: { top: 3.6, right: 7.2, bottom: 3.6, left: 7.2 },
			rotation: 0,
		});
		expect(markdownOf(title)).toBe("**Quarterly review**");
		expect(textStyleOf(title)).toEqual({
			color: "#000000",
			fontSize: 44,
			fontFamily: '"Calibri", sans-serif',
		});
		expect(title.firstChild?.attrs).toMatchObject({ textAlign: "center", lineHeight: 1.2 });
		expect(markdownOf(subtitle)).toBe("Q3, for the whole team");
		expect(markdownOf(deck.deck.child(0).child(1))).toBe(
			"Welcome everyone.\n\nSay the new project's name.",
		);
	});

	it("keeps bullets and numbers at their levels, with bold, italics, underline, strikethrough, superscript, subscript and links, and leaves out the slide's number", () => {
		const boxes = boxesOn(deck.deck, 1);
		expect(boxes.map(markdownOf)).toEqual([
			"**Goals**",
			[
				[
					"- Ship *live* slides",
					"  - with suggestions",
					"  - and notes",
					`- Keep **everything**, see [the plan](${TEST_LINK})`,
					"- x<sup>2</sup> and H<sub>2</sub>O, <u>underlined</u> and ~~struck~~",
				].join("\n"),
				"1. Write it\n2. Ship it",
			].join("\n\n"),
		]);
		expect(markdownOf(deck.deck.child(1).child(1))).toBe("Keep this one short.");
	});

	it("keeps a picture, with its words, as the image of a box where the file puts it, keeping the same picture once", () => {
		const [, words, picture] = boxesOn(deck.deck, 3);
		if (!words || !picture) throw new Error("The picture's slide lost a box");

		expect(markdownOf(words)).toBe("Every region grew, the north most of all.");
		expect(boxAttributesOf(picture)).toMatchObject({
			role: "image",
			frame: { x: 496.8, y: 108, width: 417.6, height: 374.4 },
		});
		// A picture's box has no inner margins, which a box stores as none.
		expect(picture.attrs.padding).toBeNull();
		expect(markdownOf(picture)).toBe("![The sales chart](/images/1)");
		expect(boxesOn(deck.deck, 5).map(markdownOf)).toEqual(["![](/images/1)"]);
		expect(deck.kept).toEqual([{ type: "image/png", bytes: TEST_PICTURE }]);
	});

	it("keeps a table's cells, its first row its header in the deck's own colours, a merged cell's words in the first cell it spans, and its columns' widths", () => {
		const [, table] = boxesOn(deck.deck, 4);
		if (!table) throw new Error("The table's slide lost its table");

		expect(markdownOf(table)).toBe(
			[
				"",
				"| Milestone                | Owner |",
				"| ------------------------ | ----- |",
				"| Beta, shared by everyone |       |",
				"| Launch                   | Marco |",
				"",
			].join("\n"),
		);
		const [header, , launch] = table.firstChild?.children ?? [];
		expect(textStyleOf(header?.child(0) ?? table)).toEqual({
			color: null,
			fontSize: 16,
			fontFamily: '"Calibri", sans-serif',
		});
		expect(textStyleOf(launch?.child(0) ?? table)).toMatchObject({ color: "#000000" });
		expect(table.firstChild?.firstChild?.children.map((cell) => cell.attrs.colwidth?.[0])).toEqual([
			436, 436,
		]);
	});

	it("keeps shapes with their outline and fill, and leaves out a chart and a picture of a kind a deck can't show, counting them", () => {
		const boxes = boxesOn(deck.deck, 6);
		expect(boxes.map(markdownOf)).toEqual(["**Revenue**", "", "Up 60% on last year"]);
		const [, square, ellipse] = boxes.map(boxAttributesOf);
		expect(square).toMatchObject({ fill: "#2563EB", path: null });
		expect(ellipse).toMatchObject({ fill: "#FDE68A", verticalAlign: "middle" });
		expect(ellipse?.path).toMatch(/^M 0 54 A 144 54 /);
		expect(markdownOf(deck.deck.child(6).child(1))).toBe("The chart is in the appendix too.");
		expect({ imagesLeftOut: deck.imagesLeftOut, othersLeftOut: deck.othersLeftOut }).toEqual({
			imagesLeftOut: 1,
			othersLeftOut: 1,
		});
	});

	it("keeps an empty slide, holding no boxes", () => {
		const empty = deck.deck.child(9);
		expect(bodyOf(empty).childCount).toBe(0);
		expect(empty.textContent).toBe("");
	});

	it("fails, with why, when an image it would keep can't be kept", async () => {
		const offline = new Error("offline");

		const importing = deckFromPowerPoint(await powerPointImportTestFile(), schema, () =>
			Promise.reject(offline),
		);

		await expect(importing).rejects.toBeInstanceOf(ImageNotKept);
		await expect(importing).rejects.toHaveProperty("cause", offline);
	});

	it("fails for a file that isn't a PowerPoint file", async () => {
		const notPowerPoint = new TextEncoder().encode("not a PowerPoint file");

		await expect(
			deckFromPowerPoint(new Uint8Array(notPowerPoint).buffer, schema, async () => "/images/1"),
		).rejects.toThrow();
	});
});

describe("importing a PowerPoint file that hides slides", () => {
	/** What each slide of `deck` says, on it and in its notes, and whether it is skipped when presenting. */
	const slidesOf = (deck: Node) =>
		deck.children.map((slide) => ({
			slide: bodyOf(slide).children.map(markdownOf).join("\n"),
			notes: markdownOf(slide.child(1)),
			skipped: isSkipped(slide),
		}));

	it("keeps each slide the file hides, with its notes and pictures, skipped when presenting, in the order the file presents them", async () => {
		const shownPicture = new Uint8Array(png(40, 30, [22, 163, 74]));
		const hiddenPicture = new Uint8Array(png(40, 30, [220, 38, 38]));

		const { deck, kept, ...leftOut } = await imported(
			await hidingTestFile([
				{ words: "Opening" },
				// Hidden as PowerPoint writes it, and as the other ways a file may say so.
				{ words: "Backup figures", show: "0", picture: hiddenPicture },
				{ words: "Plan", show: "1", picture: shownPicture },
				{ words: "Internal only", show: "false" },
				{ words: "Spare", show: " false " },
				{ words: "Close", show: "true" },
			]),
		);

		expect(slidesOf(deck)).toEqual([
			{ slide: "**Opening**", notes: "Opening", skipped: false },
			{
				slide: "**Backup figures**\n![Backup figures](/images/1)",
				notes: "Backup figures",
				skipped: true,
			},
			{ slide: "**Plan**\n![Plan](/images/2)", notes: "Plan", skipped: false },
			{ slide: "**Internal only**", notes: "Internal only", skipped: true },
			{ slide: "**Spare**", notes: "Spare", skipped: true },
			{ slide: "**Close**", notes: "Close", skipped: false },
		]);
		expect(kept).toEqual([
			{ type: "image/png", bytes: hiddenPicture },
			{ type: "image/png", bytes: shownPicture },
		]);
		expect(leftOut).toEqual({ slidesLeftOut: 0, imagesLeftOut: 0, othersLeftOut: 0 });
	});

	it("keeps every slide of a file that hides them all, each skipped when presenting", async () => {
		const { deck } = await imported(
			await hidingTestFile([
				{ words: "Backup figures", show: "0" },
				{ words: "Internal only", show: "false" },
			]),
		);

		expect(slidesOf(deck).map(({ notes, skipped }) => ({ notes, skipped }))).toEqual([
			{ notes: "Backup figures", skipped: true },
			{ notes: "Internal only", skipped: true },
		]);
	});

	it("takes the most slides a deck takes, hidden ones among them, and counts those past it as left out", async () => {
		const slides = Array.from({ length: MAX_IMPORTED_SLIDES + 3 }, (_slide, index) => ({
			words: `Slide ${index + 1}`,
			show: index === 1 || index === MAX_IMPORTED_SLIDES + 2 ? "0" : undefined,
		}));

		const { deck, slidesLeftOut } = await imported(await hidingTestFile(slides));

		expect(deck.childCount).toBe(MAX_IMPORTED_SLIDES);
		const read = slidesOf(deck);
		expect(read.slice(0, 3).map(({ notes, skipped }) => ({ notes, skipped }))).toEqual([
			{ notes: "Slide 1", skipped: false },
			{ notes: "Slide 2", skipped: true },
			{ notes: "Slide 3", skipped: false },
		]);
		expect(read.at(-1)?.notes).toBe(`Slide ${MAX_IMPORTED_SLIDES}`);
		expect(slidesLeftOut).toBe(3);
	});
});

/** `error` as the API answers it, which is how keeping an image fails. */
const answered = (error: FileImageNotOfType | FileImagesFull) =>
	new failureForError[error._tag]({
		message: error.userMessage,
		error: toPublicError<DomainError>(error),
	});

describe("importing pictures a PowerPoint file keeps as SVG", () => {
	let file: ArrayBuffer;
	beforeAll(async () => {
		file = await powerPointSvgTestFile();
	});

	it("keeps each as its own SVG, rather than the PNG beside it, which a picture of that PNG alone keeps", async () => {
		const { deck, kept, imagesLeftOut } = await imported(file);

		expect(kept).toEqual([
			{ type: "image/svg+xml", bytes: TEST_SVG },
			{ type: "image/svg+xml", bytes: TEST_OTHER_SVG },
			{ type: "image/png", bytes: TEST_SVG_PNG },
			{ type: "image/svg+xml", bytes: TEST_SVG_ALONE },
		]);
		expect([boxesOn(deck, 0).map(markdownOf), boxesOn(deck, 1).map(markdownOf)]).toEqual([
			[
				"![A red square](/images/1)",
				"![A red circle](/images/2)",
				"![A red square, drawn](/images/3)",
			],
			["![A green triangle](/images/4)"],
		]);
		expect(imagesLeftOut).toBe(0);
	});

	it("keeps the PNG beside an SVG the API refuses, once, and leaves out one with no PNG, counting it", async () => {
		const refused = answered(
			new FileImageNotOfType({ type: "image/svg+xml", reason: "staticSvgRefused" }),
		);
		const kept: KeepableImage[] = [];

		const { deck, imagesLeftOut } = await deckFromPowerPoint(file, schema, async (image) => {
			if (image.type === "image/svg+xml") throw refused;
			kept.push(image);
			return `/images/${kept.length}`;
		});

		expect(kept).toEqual([{ type: "image/png", bytes: TEST_SVG_PNG }]);
		expect(boxesOn(deck, 0).map(markdownOf)).toEqual([
			"![A red square](/images/1)",
			"![A red circle](/images/1)",
			"![A red square, drawn](/images/1)",
		]);
		expect(boxesOn(deck, 1)).toEqual([]);
		expect(imagesLeftOut).toBe(1);
	});

	it("keeps the PNG beside an SVG larger than a deck keeps", async () => {
		const { deck, kept } = await imported(await powerPointSvgTestFile({ largeSvg: true }));
		const [square] = boxesOn(deck, 0);
		if (!square) throw new Error("The red square's slide lost its picture");

		expect(kept[0]).toEqual({ type: "image/png", bytes: TEST_SVG_PNG });
		expect(markdownOf(square)).toBe("![A red square](/images/1)");
	});

	it("fails, with why, when an SVG can't be kept for another reason, rather than keeping its PNG", async () => {
		const full = answered(new FileImagesFull({ maxSize: MAX_FILE_IMAGES_BYTES }));
		const sent: KeepableImage[] = [];

		const importing = deckFromPowerPoint(file, schema, async (image) => {
			sent.push(image);
			throw full;
		});

		await expect(importing).rejects.toBeInstanceOf(ImageNotKept);
		await expect(importing).rejects.toHaveProperty("cause", full);
		expect(sent).toEqual([{ type: "image/svg+xml", bytes: TEST_SVG }]);
	});
});
