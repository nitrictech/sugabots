import { type FileImageType, SVG_TYPE, type WrittenFile } from "@sugabots/contracts";
import type { SlidePictureExportFailed } from "@sugabots/contracts/errors/files";
import type { FileImageIds } from "@sugabots/contracts/http";
import { liveDocumentKind } from "@sugabots/contracts/live-document-text";
import { backgroundOf, bodyOf, presentedDeckOf } from "@sugabots/contracts/live-slides";
import { SLIDE_HEIGHT, SLIDE_WIDTH } from "@sugabots/contracts/slide-geometry";
import type { Node } from "@tiptap/pm/model";
import { DateTime, Effect } from "effect";
import PDFDocument from "pdfkit";
import { drawDocumentPages } from "./document-pdf.ts";
import type { RasterHeader } from "./image-headers.ts";
import {
	type Fonts,
	metricsOf,
	piecesIn,
	type Typesetter,
	typesetterOn,
	widthOfSpaces,
} from "./pdf-fonts.ts";
import {
	type ExportImage,
	type KeptImages,
	keptImagesIn,
	SLIDE_PDF_IMAGE_TYPES,
} from "./render-input.ts";
import { BACKGROUND, isTurned, outlineInsetOf, paintOf } from "./slide-design.ts";
import { arrangedSlide, type Box, type Measure, type Pen, type Size } from "./slide-layout.ts";
import { type SvgImage, svgImagesIn } from "./svg-images.ts";

/**
 * Exports the current live content as a PDF titled after the file.
 * A document flows over portrait pages with its kept images. A GIF or WebP
 * is printed as its first frame. A deck has a page for each slide it
 * presents, a slide skipped when presenting left out with all on it
 * (`presentedDeckOf`), 16:9 and edge to edge, on its background, or white;
 * one that presents none has no PDF, and dies, as its download refuses it
 * before it is drawn (`FileDownloads.pdf`). Each box is drawn at its
 * frame, in the order the slide holds them, turned as it is turned: its fill,
 * its outline and its shape's path, then what it holds, within its padding and
 * where its vertical alignment sits it (`slide-layout.ts`). Its text is real
 * text in the app's fonts, which the file holds as much of as it draws
 * (`pdf-fonts.ts`), whatever font a stretch of it names; text in its own
 * colour and size keeps them, and text that says none is drawn as the app
 * draws text of its box's role (`slide-design.ts`), at the largest of the
 * app's steps at which the slide fits. What runs past the slide's edges is
 * cut off there. A link to an absolute address can be followed. An image the
 * deck keeps is drawn upright, as its EXIF orientation says, filling its box
 * when it is alone in a box of the image role (`imageFitOf`), when it is a PNG
 * or a JPEG PDFKit can read and hold, within the pixels a deck may have
 * unpacked to draw it (`embeddedImagesIn`), or an SVG, drawn as a PNG of it as
 * sharp as the deck shows it (`svgImagesIn`); any other image is its words in
 * a dashed box, as the app shows an image it doesn't load. Either is on a line
 * of its own, between the words around it, where the app sets it in the line
 * beside them (`piecesOfTextblock`). Speaker notes are left out.
 *
 * A character no font holds is drawn as the font's mark for a missing
 * character, marked with the character it stands for, which a reader that
 * reads such marks copies.
 *
 * `imageOf` is asked only for images of the kinds a PDF draws, and answers
 * `undefined` for one of another kind without reading it. Each image's bytes
 * are read with `imageBytes`, one image at a time, in the order the file holds
 * them, and put in the PDF as soon as they are read, before anything is laid
 * out; the PDF's bytes are given to `write` as they are made, the next only
 * once it has taken them.
 * The text is set in `fonts`, which the renderer reuses across downloads.
 */
export const pdfFileOf = <E, R>(
	fonts: Fonts,
	file: Pick<WrittenFile, "id" | "title">,
	content: Node,
	imageOf: (
		image: FileImageIds,
		kinds?: ReadonlySet<FileImageType>,
	) => Effect.Effect<ExportImage | undefined, E, R>,
	imageBytes: (imageId: string) => Effect.Effect<Uint8Array | undefined>,
	write: (bytes: Uint8Array) => Effect.Effect<void>,
): Effect.Effect<void, E | SlidePictureExportFailed, R> =>
	Effect.gen(function* () {
		const kind = liveDocumentKind(content);
		const drawn = kind === "slides" ? presentedDeckOf(content) : content;
		if (!drawn) return yield* Effect.die(new Error("A deck that presents no slide has no PDF"));
		const kinds = kind === "slides" ? SLIDE_PDF_IMAGE_TYPES : undefined;
		// A deck's speaker notes aren't drawn, so the images in them aren't read.
		const shown = kind === "slides" ? drawn.children.map(bodyOf) : [drawn];
		const found = yield* Effect.forEach(shown, (node) =>
			keptImagesIn(node, file.id, (ids) => imageOf(ids, kinds)),
		);
		const kept: KeptImages = new Map(found.flatMap((images) => [...images]));
		const createdAt = DateTime.toDateUtc(yield* DateTime.now);
		const svgs = kind === "slides" ? yield* svgImagesIn(drawn, kept) : new Map<string, SvgImage>();
		yield* pdfOf(fonts, file.title, drawn, pdfImagesOf(kept, svgs, imageBytes), createdAt, write);
	});

/**
 * A page the size of a 16:9 slide as slides apps save one: 10 inches by
 * 5.625, in points. A slide is laid out 960 wide and drawn scaled to it.
 */
const PAGE = { width: 720, height: 405 };

/**
 * Puts each image `content` draws in the PDF, read one at a time and sent as
 * soon as it is in, then lays `content` out and draws it, and sends the rest.
 */
const pdfOf = (
	fonts: Fonts,
	title: string,
	content: Node,
	images: ReadonlyMap<string, PdfImage>,
	createdAt: Date,
	write: (bytes: Uint8Array) => Effect.Effect<void>,
) =>
	Effect.gen(function* () {
		const document = new PDFDocument({
			margin: 0,
			autoFirstPage: false,
			pdfVersion: "1.4",
			displayTitle: true,
			info: { Title: title, CreationDate: createdAt },
		});
		const output = sentOn(document, write);
		const typesetter = typesetterOn(document, fonts);
		const drawn = yield* embeddedImagesIn(document, images, output.flush);
		const measure: Measure = {
			widthOf: typesetter.widthOf,
			metricsOf: (family) => metricsOf(fonts, family),
			imageSizeAt: drawn.sizeAt,
		};
		const pen = penOn(document, fonts, typesetter, drawn);
		if (liveDocumentKind(content) === "markdown")
			drawDocumentPages(document, content, measure, pen);
		else drawSlides(document, content, measure, pen);
		yield* output.end;
	});

function drawSlides(document: PDFKit.PDFDocument, deck: Node, measure: Measure, pen: Pen) {
	for (const slide of deck.children) {
		document.addPage({ size: [PAGE.width, PAGE.height], margin: 0 });
		document.scale(PAGE.width / SLIDE_WIDTH);
		pen.fill({ x: 0, y: 0, width: SLIDE_WIDTH, height: SLIDE_HEIGHT }, { color: BACKGROUND });
		const background = paintOf(backgroundOf(slide));
		if (background) {
			pen.fill({ x: 0, y: 0, width: SLIDE_WIDTH, height: SLIDE_HEIGHT }, background);
		}
		arrangedSlide(slide, measure).draw(pen);
	}
}

/**
 * What `document` writes, given to `write` once `flush` runs: a part as
 * large as `WHOLE_PART_BYTES`, such as an image's, as it is, and the parts
 * between gathered into one piece, as each piece may be a message from the
 * render worker. `end` ends the document and sends the rest of it.
 */
function sentOn(document: PDFKit.PDFDocument, write: (bytes: Uint8Array) => Effect.Effect<void>) {
	const waiting: Uint8Array[] = [];
	let ended = false;
	// PDFKit's stream would hand on its bytes only from a later tick, so they are taken as it pushes each.
	for (let written = document.read(); written !== null; written = document.read()) {
		waiting.push(written);
	}
	document.push = (bytes: Uint8Array | null) => {
		if (bytes === null) ended = true;
		else waiting.push(bytes);
		return true;
	};
	const flush = Effect.suspend(() =>
		Effect.forEach(gathered(waiting.splice(0)), write, { discard: true }),
	);
	return {
		flush,
		end: Effect.suspend(() => {
			document.end();
			// Every object the document holds is written as it is made, so it ends at once.
			if (!ended) return Effect.die(new Error("PDFKit didn't end the PDF when asked"));
			return flush;
		}),
	};
}

/** The smallest part sent as it is rather than copied into a piece with the parts around it. */
const WHOLE_PART_BYTES = 64 * 1024;

function gathered(parts: readonly Uint8Array[]): Uint8Array[] {
	const pieces: Uint8Array[] = [];
	let small: Uint8Array[] = [];
	for (const part of parts) {
		if (part.byteLength < WHOLE_PART_BYTES) {
			small.push(part);
			continue;
		}
		if (small.length > 0) pieces.push(Buffer.concat(small));
		pieces.push(part);
		small = [];
	}
	if (small.length > 0) pieces.push(Buffer.concat(small));
	return pieces;
}

const hex = (color: string) => `#${color}`;

/*
 * Images. PDFKit copies a JPEG's data into the file as it is, but may unpack
 * every pixel of a PNG to draw it, at once and holding the server while it
 * does: a PNG with transparency of its own, as a screenshot often has, is
 * unpacked whole, its transparency split from its colours, and both packed
 * again. Unpacking one here took 28 milliseconds and 11.5 MB at peak for each
 * million pixels, so the pixels a PNG may have, and a deck's PNGs may have in
 * all, are bounded, by its header, before PDFKit reads more of it. A GIF or
 * WebP in a document is unpacked to a PNG of its first frame to be drawn, so
 * it is bounded as a PNG is.
 */

/**
 * The most pixels a PNG may have to be drawn: 0.7 seconds and 290 MB to
 * unpack, as measured, with room for a screenshot of a 6K screen (20 million
 * pixels) or a 24-megapixel camera's photo.
 */
const MOST_PNG_PIXELS = 25_000_000;

/**
 * The most pixels a file's PNGs may have in all to be drawn, the first ones
 * the file holds first: 5.6 seconds to unpack, as measured, and room for
 * twenty-four screenshots of a 4K screen.
 */
const MOST_PNG_PIXELS_PER_FILE = 200_000_000;

/** The most pixels any image may have to be drawn: more than any camera's photo, which only a damaged or made-up header says. */
const MOST_PIXELS = 200_000_000;

/**
 * An image a PDF may draw: what its header says, the size it is shown at
 * when it isn't its pixels' (a PNG of an SVG is shown at the SVG's size), and
 * its bytes, read when it is put in the PDF: `undefined` once it has gone.
 */
interface PdfImage {
	readonly header: Pick<RasterHeader, "contentType" | "width" | "height">;
	readonly shownSize?: Size;
	readonly bytes: Effect.Effect<Uint8Array | undefined>;
}

/**
 * The images `kept` as a PDF draws them, by address, in the order the file
 * holds them: each raster image as it is, and each SVG as its PNG in `svgs`,
 * at its display size in CSS pixels. An SVG without one is left out.
 */
function pdfImagesOf(
	kept: KeptImages,
	svgs: ReadonlyMap<string, SvgImage>,
	imageBytes: (imageId: string) => Effect.Effect<Uint8Array | undefined>,
): Map<string, PdfImage> {
	return new Map(
		[...kept].flatMap(([address, { imageId, image }]): [string, PdfImage][] => {
			if (image.contentType !== SVG_TYPE) {
				return [[address, { header: image, bytes: Effect.suspend(() => imageBytes(imageId)) }]];
			}
			const svg = svgs.get(address);
			if (!svg) return [];
			const header = { contentType: "image/png", ...svg.pngSize } as const;
			return [[address, { header, shownSize: svg.size, bytes: Effect.succeed(svg.png) }]];
		}),
	);
}

/** An image PDFKit has read, which it holds once however often it is drawn. */
interface OpenedImage {
	width: number;
	height: number;
	/** Its EXIF orientation: from 5 on, it is drawn on its side, its width and height swapped. */
	orientation?: number;
	/** Puts it in `document`, unpacking it if it must. */
	embed(document: PDFKit.PDFDocument): void;
	/** The object it is put in, once it is; `offset` is where in the file once the object is written. */
	obj?: { offset?: number; end(): void };
	/** A PNG's transparency, packed, which PDFKit keeps once it has written it. */
	alphaChannel?: unknown;
}

/** PDFKit's reading of an image ahead of drawing it, which its typings leave out. */
interface ImageReading {
	openImage(source: Buffer): OpenedImage;
	image(image: OpenedImage, x: number, y: number, size: { width: number; height: number }): unknown;
}

function requireImageReading(
	document: PDFKit.PDFDocument,
): asserts document is PDFKit.PDFDocument & ImageReading {
	if (!("openImage" in document) || typeof document.openImage !== "function") {
		throw new Error("PDFKit document is missing openImage()");
	}
}

/** The images a file keeps as a PDF draws them. */
interface DrawnImages {
	/** The image at `address`, in the document and ready to draw: `undefined` for one that is drawn as its words. */
	at(address: string): OpenedImage | undefined;
	/** Its size as it is drawn, upright. */
	sizeAt(address: string): Size | undefined;
}

/**
 * Reads each of `images` and puts it in `document`, one at a time, running
 * `flush` after each, so its bytes are sent before the next is read. One is
 * drawn when its header gives a size that is neither empty nor past the
 * pixels it may have, the file's PNGs have room for its pixels still, and
 * PDFKit reads it and puts it in the document. Anything else about it, from
 * damaged data to a header that lies, leaves it to be drawn as its words.
 */
const embeddedImagesIn = (
	document: PDFKit.PDFDocument,
	images: ReadonlyMap<string, PdfImage>,
	flush: Effect.Effect<void>,
) =>
	Effect.gen(function* () {
		const embedded = new Map<string, OpenedImage>();
		let pngPixelsLeft = MOST_PNG_PIXELS_PER_FILE;
		for (const [address, image] of images) {
			const { contentType, width, height } = image.header;
			const pixels = width * height;
			if (!(pixels >= 1) || pixels > MOST_PIXELS) continue;
			if (contentType !== "image/jpeg") {
				if (pixels > MOST_PNG_PIXELS || pixels > pngPixelsLeft) continue;
				pngPixelsLeft -= pixels;
			}
			const bytes = yield* image.bytes;
			const png =
				!bytes || contentType === "image/png" || contentType === "image/jpeg"
					? bytes
					: yield* firstFrameOf(bytes);
			const opened = png && embeddedIn(document, png);
			if (opened) embedded.set(address, opened);
			yield* flush;
		}
		return {
			at: (address) => embedded.get(address),
			sizeAt(address) {
				const image = embedded.get(address);
				if (!image) return undefined;
				const shown = images.get(address)?.shownSize;
				if (shown) return shown;
				const sideways = (image.orientation ?? 1) > 4;
				return sideways
					? { width: image.height, height: image.width }
					: { width: image.width, height: image.height };
			},
		} satisfies DrawnImages;
	});

/** A PNG of the first frame of the GIF or WebP `bytes`, turned upright: `undefined` when it can't be read within the pixels a PNG may have. */
const firstFrameOf = (bytes: Uint8Array) =>
	Effect.promise(() => import("sharp")).pipe(
		Effect.flatMap(({ default: sharp }) =>
			Effect.tryPromise(() =>
				sharp(bytes, { limitInputPixels: MOST_PNG_PIXELS }).autoOrient().png().toBuffer(),
			),
		),
		Effect.orElseSucceed(() => undefined),
	);

/** The image `bytes` hold, read by PDFKit and put in `document`: `undefined` when PDFKit can't do either. */
function embeddedIn(document: PDFKit.PDFDocument, bytes: Uint8Array): OpenedImage | undefined {
	requireImageReading(document);
	let image: OpenedImage | undefined;
	try {
		image = document.openImage(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
		if (!(image.width >= 1 && image.height >= 1)) return undefined;
		image.embed(document);
		// It is drawn by its object alone from now on.
		image.alphaChannel = undefined;
		return image;
	} catch {
		// One that fails partway leaves its object unwritten, which the document waits for before it ends.
		if (image?.obj && image.obj.offset === undefined) image.obj.end();
		return undefined;
	}
}

function penOn(
	document: PDFKit.PDFDocument,
	fonts: Fonts,
	typesetter: Typesetter,
	images: DrawnImages,
): Pen {
	requireImageReading(document);
	/** The boxes drawing is cut off at, outermost first, down the slide. */
	const clips: Box[] = [];
	/** How many turns what is drawn is within, which take it off the slide's own lines. */
	let turns = 0;
	return {
		text(type, text, x, baseline) {
			let at = x;
			for (const piece of piecesIn(fonts, type.face, text)) {
				if (piece.kind === "space") {
					at += widthOfSpaces(type, piece);
					continue;
				}
				const drawn = typesetter.set(type.face, type.size, piece);
				if (!drawn) continue;
				// A character no font holds is drawn as missing, so what it says is given for copying and searching.
				if (piece.kind === "missing") document.markContent("Span", { actual: piece.text });
				document.fillColor(hex(type.color), type.opacity ?? 1).text(drawn, at, baseline, {
					lineBreak: false,
					baseline: "alphabetic",
					features: type.features,
					...(type.tracking ? { characterSpacing: type.tracking } : {}),
				});
				if (piece.kind === "missing") document.endMarkedContent();
				at += typesetter.setWidthOf(type, drawn);
			}
		},
		fill({ x, y, width, height }, { color, opacity = 1, radius = 0 }) {
			document.save();
			document.fillColor(hex(color), opacity);
			(radius > 0
				? document.roundedRect(x, y, width, height, radius)
				: document.rect(x, y, width, height)
			).fill();
			document.restore();
		},
		dashed({ x, y, width, height }, { color, radius }) {
			document.save();
			document
				.lineWidth(1)
				.dash(3, { space: 2 })
				.roundedRect(x + 0.5, y + 0.5, width - 1, height - 1, radius)
				.stroke(hex(color));
			document.restore();
		},
		shape({ x, y, width, height }, look) {
			const { path, fill, stroke } = look;
			document.save();
			document.translate(x, y);
			if (fill) {
				document.fillColor(hex(fill.color), fill.opacity);
				(path ? document.path(path) : document.rect(0, 0, width, height)).fill();
			}
			if (stroke) {
				// A line is drawn either side of where it runs, so one within the frame runs half its width in.
				const inset = outlineInsetOf(look);
				const outline = path
					? document.path(path)
					: document.rect(
							inset / 2,
							inset / 2,
							Math.max(0, width - inset),
							Math.max(0, height - inset),
						);
				outline
					.lineWidth(stroke.width)
					.strokeColor(hex(stroke.paint.color), stroke.paint.opacity)
					.stroke();
			}
			document.restore();
		},
		// PDFKit turns and mirrors an image upright as its EXIF orientation says, as a browser does.
		image(address, { x, y, width, height }, clip, radius) {
			const image = images.at(address);
			// PDFKit draws an image of no width or height at its own size, where the app draws nothing.
			if (!image || !(width > 0 && height > 0)) return;
			document.save();
			document.roundedRect(clip.x, clip.y, clip.width, clip.height, radius).clip();
			document.image(image, x, y, { width, height });
			document.restore();
		},
		rotated({ x, y, width, height }, degrees, draw) {
			if (!isTurned(degrees)) return draw();
			document.save();
			document.rotate(degrees, { origin: [x + width / 2, y + height / 2] });
			turns += 1;
			draw();
			turns -= 1;
			document.restore();
		},
		clipped(box, draw) {
			const { x, y, width, height } = box;
			document.save();
			document.rect(x, y, width, height).clip();
			if (turns === 0) clips.push(box);
			draw();
			if (turns === 0) clips.pop();
			document.restore();
		},
		cutsOffFrom: (y) => turns === 0 && clips.some((clip) => y >= clip.y + clip.height),
		// A link reaches only as far down as what it is drawn with shows.
		link({ x, y, width, height }, url) {
			const bottom =
				turns === 0
					? clips.reduce((lowest, clip) => Math.min(lowest, clip.y + clip.height), y + height)
					: y + height;
			if (bottom > y) document.link(x, y, width, bottom - y, url);
		},
	};
}
