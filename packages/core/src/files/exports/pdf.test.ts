import { crc32, deflateSync } from "node:zlib";
import { fileImageAddress } from "@sugabots/contracts/http";
import { documentFromMarkdown } from "@sugabots/contracts/live-document-text";
import type { Frame } from "@sugabots/contracts/slide-geometry";
import type { Node } from "@tiptap/pm/model";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { getDocumentProxy, getMeta, getResolvedPDFJS } from "unpdf";
import { describe, expect, it } from "vitest";
import { testDrawing } from "./drawing.test-support.ts";
import { type KeptBytes, keptImagesOf, writtenBy } from "./exports.test-support.ts";
import { pdfFileOf } from "./pdf.ts";
import {
	boxHtml,
	bulletsSlide,
	DECK,
	deckOf,
	FILE,
	imageHtml,
	keptImage,
	keptImages,
	listHtml,
	slideHtml,
	svgImage,
	twoSquares,
} from "./slides.test-support.ts";

/*
 * A deck's PDF, read back as a PDF reader reads it: its pages and their size,
 * the text on each in the order it is drawn, its links, its images, its
 * colours and the fonts its text is in.
 */

/**
 * The PDF of `content`, made at the start of 1970 by the test clock, given
 * those of `images` of the kinds it asks for, as a download reads them.
 */
const pdfOfContent = (content: Node, images = keptImages) => {
	const { imageOf, imageBytes } = keptImagesOf(images, FILE.id);
	return Effect.runPromise(
		writtenBy((write) => pdfFileOf(testDrawing, FILE, content, imageOf, imageBytes, write)).pipe(
			Effect.provide(TestClock.layer()),
		),
	);
};

/** The PDF of the deck `html` reads as, made at the start of 1970 by the test clock. */
const pdfFile = (html: string) => pdfOfContent(deckOf(html));

/** The PDF of the deck `html` reads as when the file keeps `images`, by the names their addresses are made from. */
const pdfWithImages = (html: string, images: Readonly<Record<string, KeptBytes>>) =>
	pdfOfContent(
		deckOf(html),
		new Map(Object.entries(images).map(([name, image]) => [keptImage(name), image])),
	);

function pngChunk(type: string, data: Uint8Array): Buffer {
	const length = Buffer.alloc(4);
	length.writeUInt32BE(data.length);
	const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
	const sum = Buffer.alloc(4);
	sum.writeUInt32BE(crc32(body));
	return Buffer.concat([length, body, sum]);
}

/**
 * A PNG `width` by `height` of colour type `colorType`, whose compressed pixel
 * data is `data`, with any `chunks` of its own before it.
 */
function png(
	width: number,
	height: number,
	{
		colorType,
		data,
		chunks = [],
	}: { colorType: number; data: Uint8Array; chunks?: readonly Buffer[] },
): KeptBytes {
	const header = Buffer.alloc(13);
	header.writeUInt32BE(width, 0);
	header.writeUInt32BE(height, 4);
	header[8] = 8;
	header[9] = colorType;
	return {
		contentType: "image/png",
		bytes: Buffer.concat([
			Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
			pngChunk("IHDR", header),
			...chunks,
			pngChunk("IDAT", data),
			pngChunk("IEND", new Uint8Array()),
		]),
	};
}

/** Rows of `width` bytes each, every one starting with the byte that says it isn't filtered. */
const rowsOf = (width: number, height: number) => Buffer.alloc((width + 1) * height);

/** A flat image with one translucent colour in its palette, which a PDF can hold only with its transparency apart. */
const translucentPng = (width: number, height: number) =>
	png(width, height, {
		colorType: 3,
		data: deflateSync(rowsOf(width, height)),
		chunks: [
			pngChunk("PLTE", Buffer.from([0x25, 0x63, 0xeb])),
			pngChunk("tRNS", Buffer.from([0x80])),
		],
	});

/** A flat RGB image, which PDFKit copies into the file without unpacking it. */
const opaquePng = (width: number, height: number) =>
	png(width, height, { colorType: 2, data: deflateSync(rowsOf(width * 3, height)) });

/** A flat RGBA image. */
const rgbaPng = (width: number, height: number) =>
	png(width, height, { colorType: 6, data: deflateSync(rowsOf(width * 4, height)) });

/** What a reader reads of each page of `file`. */
async function pagesOf(file: Uint8Array) {
	const document = await getDocumentProxy(Uint8Array.from(file));
	const { OPS } = await getResolvedPDFJS();
	return Promise.all(
		Array.from({ length: document.numPages }, async (_, index) => {
			const page = await document.getPage(index + 1);
			const [content, annotations, operators] = await Promise.all([
				page.getTextContent(),
				page.getAnnotations(),
				page.getOperatorList(),
			]);
			const items = content.items.flatMap((item) => ("str" in item ? [item] : []));
			const colorsSetBy = (operator: number) =>
				operators.fnArray.flatMap((each, at) =>
					each === operator ? [String(operators.argsArray[at]?.[0])] : [],
				);
			return {
				size: page.view,
				text: items
					.map((item) => `${item.str}${item.hasEOL ? " " : ""}`)
					.join("")
					.replace(/\s+/g, " ")
					.trim(),
				/** The size of each stretch of text, in points. */
				textSizes: items.map((item) => Math.hypot(item.transform[0], item.transform[1])),
				links: annotations.map((annotation) => annotation.url),
				/** How far up the page each stretch of text's baseline is, in points. */
				baselines: items.map((item) => Math.round(item.transform[5])),
				/** Each stretch of text that says something, its size, where it starts across the page and its baseline up it, in points. */
				stretches: items
					.filter((item) => item.str !== "")
					.map((item) => ({
						text: item.str,
						size: Math.hypot(item.transform[0], item.transform[1]),
						x: item.transform[4],
						width: item.width,
						baseline: item.transform[5],
					})),
				/** The colours text and shapes are filled with, and lines drawn in, as `#rrggbb`. */
				fills: colorsSetBy(OPS.setFillRGBColor),
				strokes: colorsSetBy(OPS.setStrokeRGBColor),
				images: operators.fnArray.filter((operator) => operator === OPS.paintImageXObject).length,
				/** How many stretches of text are drawn as the mark for a missing character, each marked with what it stands for. */
				missing: operators.fnArray.filter((operator) => operator === OPS.beginMarkedContentProps)
					.length,
				/** How many times text is drawn, where it shows or not, as a reader's search and copying find it. */
				textsDrawn: operators.fnArray.filter(
					(operator) => operator === OPS.showText || operator === OPS.showSpacedText,
				).length,
			};
		}),
	);
}

/** A 2D transform, as PDF writes one: `[a, b, c, d, e, f]`. */
type Transform = readonly number[];

/** `first`, then `then`, as one transform. */
const followedBy = ([a = 1, b = 0, c = 0, d = 1, e = 0, f = 0]: Transform, then: Transform) => {
	const [A = 1, B = 0, C = 0, D = 1, E = 0, F = 0] = then;
	return [
		a * A + b * C,
		a * B + b * D,
		c * A + d * C,
		c * B + d * D,
		e * A + f * C + E,
		e * B + f * D + F,
	];
};

/** What a reader draws of each image on page `number` of `file`: its pixels, and its size on the page, in points. */
async function imagesOn(file: Uint8Array, number: number) {
	const document = await getDocumentProxy(Uint8Array.from(file));
	const { OPS } = await getResolvedPDFJS();
	const page = await document.getPage(number);
	const { fnArray, argsArray } = await page.getOperatorList();
	const saved: Transform[] = [];
	let transform: Transform = [1, 0, 0, 1, 0, 0];
	const drawn: Promise<{ width: number; height: number; pixels: Pixels }>[] = [];
	fnArray.forEach((operator, at) => {
		const args = argsArray[at];
		if (operator === OPS.save) saved.push(transform);
		if (operator === OPS.restore) transform = saved.pop() ?? transform;
		if (operator === OPS.transform) transform = followedBy(args, transform);
		if (operator !== OPS.paintImageXObject) return;
		const [a = 0, b = 0, c = 0, d = 0] = transform;
		const id: string = args[0];
		const objects = id.startsWith("g_") ? page.commonObjs : page.objs;
		// A reader unpacks an image apart from listing what the page draws, and calls back once it has.
		const pixels = new Promise<Pixels>((resolve) => objects.get(id, resolve));
		drawn.push(
			pixels.then((pixels) => ({ width: Math.hypot(a, b), height: Math.hypot(c, d), pixels })),
		);
	});
	return Promise.all(drawn);
}

/** An image's pixels as a reader unpacks them, each `data.length / (width * height)` bytes. */
interface Pixels {
	width: number;
	height: number;
	data: Uint8ClampedArray;
}

/** The colour at a point `across` and `down` `pixels`, as fractions of their width and height, as `#rrggbb`. */
function colourIn({ width, height, data }: Pixels, across: number, down: number) {
	const bytesPerPixel = data.length / (width * height);
	const at = (Math.floor(height * down) * width + Math.floor(width * across)) * bytesPerPixel;
	return `#${[...data.subarray(at, at + 3)].map((value) => value.toString(16).padStart(2, "0")).join("")}`;
}

/** A page's height, in points; a reader measures how far up a page something is from its foot. */
const PAGE_HEIGHT = 405;

/** The points to a slide's pixel, on a page 720 points wide for a slide 960 pixels wide. */
const POINTS_PER_SLIDE_PX = 0.75;

/** Whether `stretch` of text starts inside `frame`, in a slide's pixels: across it, and its baseline between the frame's top and foot. */
const startsInside = ({ x, baseline }: { x: number; baseline: number }, frame: Frame) =>
	x >= frame.x * POINTS_PER_SLIDE_PX &&
	x < (frame.x + frame.width) * POINTS_PER_SLIDE_PX &&
	baseline < PAGE_HEIGHT - frame.y * POINTS_PER_SLIDE_PX &&
	baseline > PAGE_HEIGHT - (frame.y + frame.height) * POINTS_PER_SLIDE_PX;

/** The baseline of the stretch of text saying `text`, of a page's `stretches`. */
const baselineOf = (stretches: readonly { text: string; baseline: number }[], text: string) =>
	stretches.find((stretch) => stretch.text === text)?.baseline;

/** The app's accent colour, which a section break's bar is filled with. */
const ACCENT = "#2563eb";

/**
 * The fonts `file` holds a subset of, by name, which a PDF writes before the
 * six letters naming the subset. A font's dictionary is plain text in the file.
 */
const fontsIn = (file: Uint8Array) =>
	[
		...new Set(
			[
				...Buffer.from(file)
					.toString("latin1")
					.matchAll(/\/BaseFont \/[A-Z]{6}\+([\w-]+)/g),
			].map(([, name]) => name),
		),
	].sort();

describe("a document's PDF", () => {
	it("continues prose, lists and tables across portrait pages, including a cell taller than a page", async () => {
		const sentences = Array.from(
			{ length: 155 },
			(_, i) => `Paragraph sentence ${i + 1} ends here.`,
		);
		const cellLines = Array.from({ length: 72 }, (_, i) => `Milestone ${i + 1}`);
		const rows = Array.from({ length: 64 }, (_, i) => `| Task ${i + 1} | In progress |`);
		const content = documentFromMarkdown(
			[
				"# Launch review",
				sentences.join(" "),
				"### Next steps",
				"4. Approve the plan\n5. Notify the team",
				[
					"| Task | Status |",
					"| --- | --- |",
					`| ${cellLines.join("<br>")} | Ready |`,
					...rows,
				].join("\n"),
				"End of the review.",
			].join("\n\n"),
		);
		const pages = await pagesOf(await pdfOfContent(content));
		const text = pages.map((page) => page.text).join(" ");

		expect(pages.length).toBeGreaterThan(3);
		expect(text).toContain(sentences.join(" "));
		expect(text).toMatch(/Next steps 4\. Approve the plan 5\. Notify the team/);
		expect(text.match(/Milestone \d+/g)).toEqual(cellLines);
		expect(text.match(/Task \d+/g)).toEqual(rows.map((_, i) => `Task ${i + 1}`));
		expect(pages.at(-1)?.text).toMatch(/End of the review\.$/);
		for (const page of pages) {
			const [, , width = 0, height = 0] = page.size;
			expect(height).toBeGreaterThan(width);
			expect(page.text).not.toBe("");
			expect(
				page.stretches.filter(
					(stretch) =>
						stretch.x < 0 ||
						stretch.x + stretch.width > width ||
						stretch.baseline <= 0 ||
						stretch.baseline + stretch.size > height,
				),
			).toEqual([]);
		}
	});

	it("embeds each kind of kept image and prints the words of an external image", async () => {
		const images = new Map(keptImages);
		images.set(keptImage("gif"), {
			contentType: "image/gif",
			bytes: Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64"),
		});
		const pictures = [...images.keys()].map((address) => `![Kept picture](${address})`);
		const content = documentFromMarkdown(
			[...pictures, "![External picture](https://example.com/photo.jpg)"].join("\n\n"),
		);

		const [page] = await pagesOf(await pdfOfContent(content, images));

		expect(page?.images).toBe(4);
		expect(page?.text).toBe("External picture");
	});

	it("reads each image once, as it is put in the file, after sending what came before it", async () => {
		const { imageOf, imageBytes } = keptImagesOf(keptImages, FILE.id);
		const pictures = [...keptImages.keys()].map((address) => `![Kept picture](${address})`);
		const content = documentFromMarkdown([...pictures, ...pictures].join("\n\n"));
		const happened: string[] = [];

		const file = await Effect.runPromise(
			writtenBy((write) =>
				pdfFileOf(
					testDrawing,
					FILE,
					content,
					imageOf,
					(imageId) => {
						happened.push(`read ${imageId}`);
						return imageBytes(imageId);
					},
					(bytes) => {
						happened.push("sent");
						return write(bytes);
					},
				),
			).pipe(Effect.provide(TestClock.layer())),
		);

		const reads = happened.filter((event) => event.startsWith("read"));
		expect(new Set(reads).size).toBe(keptImages.size);
		expect(reads).toHaveLength(keptImages.size);
		expect(
			happened.slice(1).every((event, index) => event === "sent" || happened[index] === "sent"),
		).toBe(true);
		expect((await pagesOf(file))[0]?.images).toBe(2 * keptImages.size);
	});
});

describe("a deck's PDF", () => {
	it("is a page for each slide, in order, each the size of a 16:9 slide, its words real text", async () => {
		const pages = await pagesOf(await pdfFile(DECK));

		expect(pages.map(({ size }) => size)).toEqual(Array(7).fill([0, 0, 720, 405]));
		expect(pages.map(({ text }) => text)).toEqual([
			"Launch review Q3, for the whole team",
			"Goals Ship live slides with suggestions and notes Keep everything, nothing lost: markdown , x2, H2O, this and that Read the plan, not this 3. Third 4. Fourth Quoted bun run dev",
			"Members and bots Members Type in the page Bots 1. Suggest changes",
			"The chart Sales went up.",
			"Part 2 Where we are",
			"Nothing a member writes is lost. The team",
			"Owners Milestone Owner Beta Priya Launch Marco",
		]);
	});

	it("leaves out each slide skipped when presenting, with all on it, and speaker notes, never reading their images", async () => {
		const asked: string[] = [];
		const deck = deckOf(
			[
				slideHtml([boxHtml("<p>Opening</p>")], {
					notes: `<p>Point at ${imageHtml("Notes chart", keptImage("image/jpeg"))}</p>`,
				}),
				slideHtml(
					[boxHtml(`<p>Backup figures ${imageHtml("Backup chart", keptImage("image/png"))}</p>`)],
					{ skipped: true },
				),
				slideHtml([boxHtml("<p>Close</p>")]),
			].join(""),
		);

		const { imageOf, imageBytes } = keptImagesOf(keptImages, FILE.id);
		const file = await Effect.runPromise(
			writtenBy((write) =>
				pdfFileOf(
					testDrawing,
					FILE,
					deck,
					(image, kinds) => {
						asked.push(fileImageAddress(image));
						return imageOf(image, kinds);
					},
					imageBytes,
					write,
				),
			).pipe(Effect.provide(TestClock.layer())),
		);

		const pages = await pagesOf(file);
		expect(pages.map(({ text }) => text)).toEqual(["Opening", "Close"]);
		expect(pages.map(({ images }) => images)).toEqual([0, 0]);
		expect(asked).toEqual([]);
	});

	it("holds the app's fonts at the weights its slides draw, and none of the speaker notes", async () => {
		const file = await pdfFile(DECK);

		expect(fontsIn(file)).toEqual([
			"JetBrainsMono-Regular",
			"Rubik-Bold",
			"Rubik-Italic",
			"Rubik-Medium",
			"Rubik-Regular",
			"Rubik-SemiBold",
		]);
		const [title] = await pagesOf(file);
		expect(title?.text).not.toContain("Welcome");
	});

	it("links text where a link may go, and nowhere else", async () => {
		const pages = await pagesOf(await pdfFile(DECK));

		expect(pages.map(({ links }) => links)).toEqual([
			[],
			["https://example.com/plan"],
			[],
			[],
			[],
			[],
			[],
		]);
	});

	it("draws a section break's accent bar over its label, and none on a slide without one", async () => {
		const pages = await pagesOf(await pdfFile(DECK));

		expect(pages[4]?.fills).toContain(ACCENT);
		expect(pages[1]?.fills).not.toContain(ACCENT);
	});

	it("draws the deck's own PNG and JPEG images, and any other image as its words", async () => {
		const [slide] = await pagesOf(
			await pdfFile(
				slideHtml(
					[
						boxHtml("<h2>Charts</h2>", { role: "title" }),
						boxHtml(
							`<p>${imageHtml("Theirs", keptImage("image/png", "0199a3a0-0000-7000-8000-000000000009"))} and ${imageHtml("A WebP chart", keptImage("image/webp"))}</p>`,
							{ role: "text" },
						),
						boxHtml(
							`<p>${imageHtml("The launch chart", keptImage("image/png"))}</p><p><a href="https://example.com/photo">${imageHtml("The photo", keptImage("image/jpeg"))}</a></p>`,
							{ role: "image", verticalAlign: "middle" },
						),
					],
					{ layout: "image" },
				),
			),
		);

		expect(slide?.images).toBe(2);
		expect(slide?.text).toBe("Charts Theirs and A WebP chart");
		expect(slide?.links).toEqual(["https://example.com/photo"]);
	});

	it("draws SVGs in their colours and at their displayed sizes", async () => {
		const file = await pdfWithImages(
			[
				slideHtml(
					[
						boxHtml(`<p>${imageHtml("Two squares", keptImage("filling"))}</p>`, {
							role: "image",
							verticalAlign: "middle",
						}),
					],
					{ layout: "image" },
				),
				slideHtml([
					// Its text 300 of a slide's pixels across, within its padding.
					boxHtml(
						["small", "wide", "relative CSS"]
							.map((name) => `<p>${imageHtml(`Sized by ${name}`, keptImage(name))}</p>`)
							.join(""),
						{ frame: { x: 40, y: 10, width: 320, height: 520 }, style: "padding: 10px" },
					),
				]),
			].join(""),
			{
				filling: svgImage(twoSquares()),
				small: svgImage(twoSquares('id="small" width="200" height="100"')),
				wide: svgImage(twoSquares("", 60)),
				"relative CSS": svgImage(twoSquares('style="width: 100%; height: auto"', 60)),
			},
		);

		const pages = await pagesOf(file);
		expect(pages.map(({ text, images }) => ({ text, images }))).toEqual([
			{ text: "", images: 1 },
			{ text: "", images: 3 },
		]);
		const [filling] = await imagesOn(file, 1);
		const [small, wide, relativeCss] = await imagesOn(file, 2);
		// Filling the image layout's box, 372 of a slide's pixels across, from its PNG at twice that.
		expect(filling).toMatchObject({
			width: expect.closeTo(372 * POINTS_PER_SLIDE_PX, 1),
			height: expect.closeTo(186 * POINTS_PER_SLIDE_PX, 1),
			pixels: { width: 744, height: 372 },
		});
		// At its own 200 by 100, as the app shows it in a line of text.
		expect(small).toMatchObject({
			width: expect.closeTo(200 * POINTS_PER_SLIDE_PX, 1),
			height: expect.closeTo(100 * POINTS_PER_SLIDE_PX, 1),
			pixels: { width: 400, height: 200 },
		});
		// Given only its viewBox's proportions, by attributes or CSS, as wide as its text, as the app shows it.
		for (const relative of [wide, relativeCss]) {
			expect(relative).toMatchObject({
				width: expect.closeTo(300 * POINTS_PER_SLIDE_PX, 1),
				height: expect.closeTo(150 * POINTS_PER_SLIDE_PX, 1),
				pixels: { width: 600, height: 300 },
			});
		}
		const drawn = [filling, small, wide, relativeCss].flatMap((image) => (image ? [image] : []));
		for (const { pixels } of drawn) {
			expect(colourIn(pixels, 0.25, 0.5)).toBe("#ff0000");
			expect(colourIn(pixels, 0.75, 0.5)).toBe("#0000ff");
		}
	});

	it("reports the slide and picture when an SVG cannot be drawn", async () => {
		await expect(
			pdfWithImages(
				bulletsSlide("Sales", `<p>${imageHtml("Revenue chart", keptImage("broken"))}</p>`),
				{ broken: svgImage('<svg xmlns="http://www.w3.org/2000/svg"><rect') },
			),
		).rejects.toMatchObject({
			_tag: "SlidePictureExportFailed",
			slideNumber: 1,
			description: "Revenue chart",
		});
	});

	it("draws a slide's text a step smaller while it doesn't fit, and cuts off what still runs over, on its one page", async () => {
		const points = Array.from({ length: 30 }, (_, index) => `Point ${index + 1}`);
		const pages = await pagesOf(
			await pdfFile(
				[
					bulletsSlide("Short", listHtml("ul", ["Point"])),
					bulletsSlide("Long", listHtml("ul", points)),
				].join(""),
			),
		);

		expect(pages).toHaveLength(2);
		const [short, long] = pages;
		// A bullet's text is 1.5 units, a unit being a 60th of the slide's 720 points.
		expect(short?.textSizes.at(-1)).toBeCloseTo(18);
		expect(long?.textSizes.at(-1)).toBeCloseTo(18 * 0.7);
		expect(long?.text).toContain("Point 1 ");
		expect(long?.text).not.toContain("Point 30");
	});

	it("keeps a file whole around text its fonts have no characters for", async () => {
		const [slide] = await pagesOf(
			await pdfFile(
				slideHtml([boxHtml("<h1>Ünïcödé Łódź жизнь 日本語 😀👍🏽</h1><p>The rest</p>")]),
			),
		);

		expect(slide?.text).toMatch(/^Ünïcödé Łódź жизнь .* The rest$/);
	});

	it("gives a deck that says nothing a blank page", async () => {
		const pages = await pagesOf(await pdfFile(""));

		expect(pages).toEqual([expect.objectContaining({ size: [0, 0, 720, 405], text: "" })]);
	});

	it("draws an image with more pixels than may be unpacked to draw it as its words, and a screenshot and an opaque photo as themselves", async () => {
		const pages = await pagesOf(
			await pdfWithImages(
				[
					bulletsSlide(
						"Charts",
						`<p>${imageHtml("A huge chart", keptImage("huge"))}</p><p>${imageHtml("A screenshot", keptImage("screen"))}</p>`,
					),
					bulletsSlide(
						"Shots",
						`<p>${imageHtml("A Retina screenshot", keptImage("retina"))}</p><p>${imageHtml("A photo", keptImage("photo"))}</p>`,
					),
				].join(""),
				{
					huge: translucentPng(6000, 4200),
					screen: rgbaPng(1920, 1080),
					retina: rgbaPng(2880, 1800),
					photo: opaquePng(6000, 4000),
				},
			),
		);

		expect(pages.map(({ text, images }) => ({ text, images }))).toEqual([
			{ text: "Charts A huge chart", images: 1 },
			{ text: "Shots A Retina screenshot", images: 1 },
		]);
	});

	it("draws a damaged image as its words, and the rest of the deck", async () => {
		const zeroWideJpeg: KeptBytes = {
			contentType: "image/jpeg",
			bytes: Buffer.from([
				0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x02, 0x00, 0x00, 0x03, 0x01, 0x22, 0x00,
				0x02, 0x11, 0x01, 0x03, 0x11, 0x01, 0xff, 0xd9,
			]),
		};
		const pages = await pagesOf(
			await pdfWithImages(
				[
					bulletsSlide(
						"Damaged",
						`<p>${imageHtml("Bad pixels", keptImage("bad"))}</p><p>${imageHtml("No width", keptImage("zero"))}</p>`,
					),
					bulletsSlide("Next", ""),
				].join(""),
				{
					bad: png(64, 64, { colorType: 6, data: Buffer.from("not deflate data at all") }),
					zero: zeroWideJpeg,
				},
			),
		);

		expect(pages.map(({ text, images }) => ({ text, images }))).toEqual([
			{ text: "Damaged Bad pixels No width", images: 0 },
			{ text: "Next", images: 0 },
		]);
	});

	it("links only to absolute addresses, written as a reader can follow them, wherever the file is saved", async () => {
		const [slide] = await pagesOf(
			await pdfFile(
				bulletsSlide(
					"Links",
					'<p><a href="/projects/abc/files/def">in the app</a> <a href="plan.pdf">beside it</a> <a href="../secret.txt">up</a> <a href="#top">here</a> <a href="https://example.com/café?q=日本">café</a> <a href="mailto:team@example.com">mail</a></p>',
				),
			),
		);

		expect(slide?.text).toBe("Links in the app beside it up here café mail");
		expect(slide?.links).toEqual([
			"https://example.com/caf%C3%A9?q=%E6%97%A5%E6%9C%AC",
			"mailto:team@example.com",
		]);
	});

	it("lays out a word far longer than its line, in a cell of a wide table", async () => {
		const columns = 40;
		const row = (tag: "th" | "td", cells: readonly string[]) =>
			`<tr>${cells.map((cell) => `<${tag}><p>${cell}</p></${tag}>`).join("")}</tr>`;
		const cells = Array.from({ length: columns }, (_, index) =>
			index === 0 ? "y".repeat(130_000) : "x",
		);
		const [slide] = await pagesOf(
			await pdfFile(
				bulletsSlide(
					"Wide",
					`<table>${row("th", Array(columns).fill("H"))}${row("td", cells)}</table>`,
				),
			),
		);

		expect(slide?.text).toMatch(/^Wide H H/);
	});

	it("leaves out what is past the foot of the slide, numbers and all", async () => {
		const list = (length: number) =>
			bulletsSlide(
				"Long",
				listHtml(
					"ol",
					Array.from({ length }, (_, index) => `Item ${index + 1}`),
				),
			);
		const [short, long] = await pagesOf(await pdfFile(`${list(20)}${list(400)}`));

		expect(long?.text).toBe(short?.text);
		expect(long?.textsDrawn).toBe(short?.textsDrawn);
	});

	it("draws symbols in fonts that hold them, and characters that show nothing as nothing", async () => {
		const file = await pdfFile(
			bulletsSlide(
				"Plan A → B ✓",
				"<p>π ≥ 3 ≠ ∞ ★ ✗ <strong>Δ ⇒ α</strong> co&#x200b;operate soft&#xad;hyphen 10&#x2009;000</p><table><tr><th><p>Done</p></th><th><p>Next</p></th></tr><tr><td><p>✓</p></td><td><p>→ <code>a ≤ b</code></p></td></tr></table><p>first&#x2028;second</p>",
			),
		);
		const fonts = fontsIn(file);
		const [slide] = await pagesOf(file);

		expect(slide?.missing).toBe(0);
		expect(fonts).toEqual(
			expect.arrayContaining(["NotoSans-Bold", "NotoSansMath-Regular", "NotoSansSymbols2-Regular"]),
		);
		expect(slide?.text).toContain("cooperate softhyphen");
		const baselines = slide?.baselines ?? [];
		expect(new Set(baselines.slice(-2)).size).toBe(2);
	});

	it("draws each box at its frame on the slide's background, filled and outlined, and text of its own colour and size as it says", async () => {
		const title = { x: 480, y: 300, width: 400, height: 60 };
		const list = { x: 80, y: 64, width: 360, height: 200 };
		const deck = deckOf(
			slideHtml(
				[
					boxHtml("<h2>Goals</h2>", {
						role: "title",
						frame: title,
						style: "background: #1e3a8a; border: 2px solid #93c5fd",
					}),
					boxHtml(
						'<ul><li><p><span style="color: #fbbf24; font-size: 40px">Ship it</span></p></li></ul>',
						{ role: "body", frame: list },
					),
				],
				{ layout: "bullets", background: "#0f172a" },
			),
		);

		const [slide] = await pagesOf(await pdfOfContent(deck));

		const [goals, shipIt] = ["Goals", "Ship it"].map((text) =>
			slide?.stretches.find((stretch) => stretch.text === text),
		);
		// A heading starts at the left of its box, within its outline.
		expect(goals?.x).toBeCloseTo((title.x + 2) * POINTS_PER_SLIDE_PX);
		expect(goals && startsInside(goals, title)).toBe(true);
		expect(shipIt && startsInside(shipIt, list)).toBe(true);
		expect(shipIt?.size).toBeCloseTo(40 * POINTS_PER_SLIDE_PX);
		expect(slide?.fills).toEqual(expect.arrayContaining(["#0f172a", "#1e3a8a", "#fbbf24"]));
		expect(slide?.strokes).toContain("#93c5fd");
	});

	it("keeps a box's text at full size where it runs past its frame into room below it, and steps it down where a box below leaves it none", async () => {
		const points = listHtml(
			"ul",
			Array.from({ length: 6 }, (_, index) => `Point ${index + 1}`),
		);
		const list = { x: 80, y: 142, width: 800, height: 60 };
		const slideWith = (titleFrame: Frame, listFrame: Frame) =>
			slideHtml(
				[
					boxHtml("<h2>Points</h2>", { role: "title", frame: titleFrame }),
					boxHtml(points, { role: "body", frame: listFrame }),
				],
				{ layout: "bullets" },
			);
		const roomy = slideWith({ x: 80, y: 64, width: 800, height: 46 }, list);
		// The title placed just under the list's frame, across the same width.
		const crowded = slideWith(
			{ x: 80, y: 130, width: 800, height: 46 },
			{ x: 80, y: 64, width: 800, height: 60 },
		);

		const [roomyPage] = await pagesOf(await pdfFile(roomy));
		const [crowdedPage] = await pagesOf(await pdfFile(crowded));

		// A bullet's text is 1.5 units, a unit being a 60th of the slide's 720 points.
		expect(roomyPage?.textSizes.at(-1)).toBeCloseTo(18);
		expect(baselineOf(roomyPage?.stretches ?? [], "Point 6")).toBeLessThan(
			PAGE_HEIGHT - (list.y + list.height) * POINTS_PER_SLIDE_PX,
		);
		expect(crowdedPage?.textSizes.at(-1)).toBeCloseTo(18 * 0.7);
	});

	it("is the same file each time, titled as the deck, and naming nobody", async () => {
		const [first, second] = await Promise.all([pdfFile(DECK), pdfFile(DECK)]);

		expect(Buffer.from(first ?? []).equals(Buffer.from(second ?? []))).toBe(true);
		const { info } = await getMeta(first.slice());
		expect(info).toMatchObject({ Title: "Launch review", CreationDate: "D:19700101000000Z" });
		expect(info).not.toHaveProperty("Author");
	});
});
