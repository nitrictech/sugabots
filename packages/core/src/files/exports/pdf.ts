import { fliph, flipv, PhotonImage, rotate } from "@cf-wasm/photon";
import { type FileImageType, imageTypeOf, SVG_TYPE, type WrittenFile } from "@sugabots/contracts";
import type { SlidePictureExportFailed } from "@sugabots/contracts/errors/files";
import type { FileImageIds } from "@sugabots/contracts/http";
import { liveDocumentKind } from "@sugabots/contracts/live-document-text";
import { backgroundOf, bodyOf, presentedDeckOf } from "@sugabots/contracts/live-slides";
import { SLIDE_HEIGHT, SLIDE_WIDTH } from "@sugabots/contracts/slide-geometry";
import type { Node } from "@tiptap/pm/model";
import { DateTime, Effect } from "effect";
import PDFDocument from "pdfkit";
import { drawDocumentPages } from "./document-pdf.ts";
import type { Drawing } from "./drawing.ts";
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
 * `undefined` for one of another kind without reading it. Each image is read
 * with `imageBytes`, one at a time, and the PDF's bytes go to `write` as they
 * are made. The text is set in `drawing`'s fonts and SVGs are drawn with its
 * resvg, which the renderer reuses across downloads.
 */
export const pdfFileOf = <E, R, B>(
	drawing: Drawing,
	file: Pick<WrittenFile, "id" | "title">,
	content: Node,
	imageOf: (
		image: FileImageIds,
		kinds?: ReadonlySet<FileImageType>,
	) => Effect.Effect<ExportImage | undefined, E, R>,
	imageBytes: (imageId: string) => Effect.Effect<Uint8Array | undefined, B>,
	write: (bytes: Uint8Array) => Effect.Effect<void>,
): Effect.Effect<void, E | B | SlidePictureExportFailed, R> =>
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
		const svgs =
			kind === "slides"
				? yield* svgImagesIn(drawing.svgs, drawn, kept)
				: new Map<string, SvgImage>();
		const images = pdfImagesOf(kept, svgs, imageBytes);
		yield* pdfOf(drawing, file.title, drawn, images, createdAt, write);
	});

/**
 * A page the size of a 16:9 slide as slides apps save one: 10 inches by
 * 5.625, in points. A slide is laid out 960 wide and drawn scaled to it.
 */
const PAGE = { width: 720, height: 405 };

const pdfOf = <B>(
	{ fonts }: Drawing,
	title: string,
	content: Node,
	images: ReadonlyMap<string, PdfImage<B>>,
	createdAt: Date,
	write: (bytes: Uint8Array) => Effect.Effect<void>,
) =>
	Effect.gen(function* () {
		const { document, output } = sentPdf(
			{
				margin: 0,
				autoFirstPage: false,
				pdfVersion: "1.4",
				displayTitle: true,
				info: { Title: title, CreationDate: createdAt },
			},
			write,
		);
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
 * A document made with `options` whose output goes to `write` on `flush`,
 * small parts gathered into one piece, as each piece is a chunk of the
 * download's stream.
 */
function sentPdf(
	options: PDFKit.PDFDocumentOptions,
	write: (bytes: Uint8Array) => Effect.Effect<void>,
) {
	const waiting: Uint8Array[] = [];
	let ended = false;
	// PDFKit's stream would hand on its bytes only from a later tick, so they are taken as it pushes
	// each, from the header its constructor pushes on. Its Node and browser builds both push this way.
	class SentDocument extends PDFDocument {
		override push(bytes: Uint8Array | null) {
			if (bytes === null) ended = true;
			else waiting.push(bytes);
			return true;
		}
	}
	const document = new SentDocument(options);
	const flush = Effect.suspend(() =>
		Effect.forEach(gathered(waiting.splice(0)), write, { discard: true }),
	);
	const output = {
		flush,
		end: Effect.suspend(() => {
			document.end();
			// Every object the document holds is written as it is made, so it ends at once.
			if (!ended) return Effect.die(new Error("PDFKit didn't end the PDF when asked"));
			return flush;
		}),
	};
	return { document: document as PDFKit.PDFDocument, output };
}

/** Parts this big are sent alone rather than copied into a piece. */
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
 * Images. PDFKit copies a JPEG's data into the file as it is, and a PNG's
 * when it is opaque and not interlaced, but unpacks every pixel of any other
 * PNG to draw it, at once and holding the renderer while it does: a PNG with
 * transparency of its own, as a screenshot often has, is unpacked whole, its
 * transparency split from its colors, and both packed again. A GIF or WebP
 * is drawn as a PNG of its first frame, which photon's WebAssembly unpacks,
 * and whose memory keeps the most it has ever held for the renderer's life.
 *
 * The renderer is a Worker, whose isolate has 128 MB for everything it holds:
 * its code and fonts, resvg's and photon's memory, and every file it is
 * rendering. A picture is unpacked and packed again without a pause, so no
 * two files the isolate renders unpack theirs at once, and each is bounded by
 * its header, as measured unpacking them in V8 (the high-water mark of the
 * process):
 * a PNG PDFKit unpacks took about 15 MB for each million pixels, and a GIF
 * or WebP grew photon's memory by about 14 MB for each million.
 */

/**
 * The most pixels a PNG PDFKit copies as it is may have to be drawn: the
 * time it takes to read is what bounds it, as it isn't unpacked.
 */
const MOST_PNG_PIXELS = 25_000_000;

/**
 * The most pixels a PNG PDFKit unpacks may have to be drawn: about 32 MB at
 * the peak, with room for a screenshot of a 1080p screen, and for the PNG
 * of the largest SVG picture (`svg-images.ts`).
 */
const MOST_UNPACKED_PNG_PIXELS = 2_100_000;

/**
 * The most pixels a GIF's or WebP's first frame may have to be drawn: photon
 * keeps about 15 MB for it, and its PNG, which PDFKit unpacks, about as much
 * at the peak.
 */
const MOST_FIRST_FRAME_PIXELS = 1_000_000;

/**
 * The most pixels a file's PNGs may have in all to be drawn, the first ones
 * the file holds first: 5.6 seconds to unpack, as measured, and room for
 * twenty-four screenshots of a 4K screen.
 */
const MOST_PNG_PIXELS_PER_FILE = 200_000_000;

/** The most pixels any image may have to be drawn: more than any camera's photo, which only a damaged or made-up header says. */
const MOST_PIXELS = 200_000_000;

/** An image a PDF may draw, and the size it is shown at when it isn't its pixels' (an SVG's PNG). */
interface PdfImage<B> {
	readonly header: Pick<RasterHeader, "contentType" | "width" | "height" | "orientation">;
	readonly shownSize?: Size;
	readonly bytes: Effect.Effect<Uint8Array | undefined, B>;
}

/** `kept` as the PDF draws them, in file order: each SVG as its PNG in `svgs`, left out without one. */
function pdfImagesOf<B>(
	kept: KeptImages,
	svgs: ReadonlyMap<string, SvgImage>,
	imageBytes: (imageId: string) => Effect.Effect<Uint8Array | undefined, B>,
): Map<string, PdfImage<B>> {
	return new Map(
		[...kept].flatMap(([address, { imageId, image }]): [string, PdfImage<B>][] => {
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
 * Puts each of `images` in `document`, one at a time, running `flush` after
 * each. One past the pixel limits, or that PDFKit can't read, is drawn as its
 * words.
 */
const embeddedImagesIn = <B>(
	document: PDFKit.PDFDocument,
	images: ReadonlyMap<string, PdfImage<B>>,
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
				if (contentType !== "image/png" && pixels > MOST_FIRST_FRAME_PIXELS) continue;
				pngPixelsLeft -= pixels;
			}
			const bytes = yield* image.bytes;
			const png =
				!bytes || contentType === "image/png" || contentType === "image/jpeg"
					? bytes
					: firstFrameOf(bytes, image.header.orientation);
			const fits = png && !(isUnpackedByPdfKit(png) && pixels > MOST_UNPACKED_PNG_PIXELS);
			const opened = fits && embeddedIn(document, png);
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

/**
 * A PNG of the first frame of the GIF or WebP `bytes`, turned upright as
 * its EXIF `orientation` says: `undefined` when it can't be read. Its
 * header has already been held to the pixels a PNG may have.
 */
function firstFrameOf(bytes: Uint8Array, orientation = 1): Uint8Array | undefined {
	let image: PhotonImage | undefined;
	try {
		image = PhotonImage.new_from_byteslice(bytes);
		const upright = uprightOf(image, orientation);
		if (upright !== image) image.free();
		image = upright;
		return image.get_bytes();
	} catch {
		return undefined;
	} finally {
		image?.free();
	}
}

/** `image` turned and mirrored as EXIF's `orientation` says it is shown: `image` itself, changed, or a new image. */
function uprightOf(image: PhotonImage, orientation: number): PhotonImage {
	const turned = CLOCKWISE_TURNS[orientation] ? rotate(image, CLOCKWISE_TURNS[orientation]) : image;
	if (orientation === 4) flipv(turned);
	if (orientation === 2 || orientation === 5 || orientation === 7) fliph(turned);
	return turned;
}

/** How far an image of each EXIF orientation is turned clockwise to show it, in degrees, before any mirroring. */
const CLOCKWISE_TURNS: Readonly<Record<number, number>> = { 3: 180, 5: 90, 6: 90, 7: 270, 8: 270 };

/**
 * Whether PDFKit unpacks the PNG `bytes` to draw it: when it has
 * transparency of its own, a palette with transparency, or is interlaced.
 * Anything else, a JPEG among it, is copied into the file as it is.
 */
function isUnpackedByPdfKit(bytes: Uint8Array): boolean {
	if (imageTypeOf(bytes) !== "image/png" || bytes.byteLength < PNG_IHDR_END) return false;
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const colorType = view.getUint8(PNG_COLOR_TYPE_AT);
	if (colorType === PNG_GREY_AND_ALPHA || colorType === PNG_COLOR_AND_ALPHA) return true;
	if (view.getUint8(PNG_INTERLACE_AT) !== 0) return true;
	if (colorType !== PNG_PALETTE) return false;
	for (let at = PNG_SIGNATURE_LENGTH; at + 8 <= bytes.byteLength; ) {
		const type = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
		if (type === "tRNS") return true;
		if (type === "IDAT") return false;
		at += 12 + view.getUint32(at);
	}
	return false;
}

// Where a PNG's header says how its pixels are kept (the PNG specification, section 11.2.2).
const PNG_SIGNATURE_LENGTH = 8;
const PNG_COLOR_TYPE_AT = 25;
const PNG_INTERLACE_AT = 28;
const PNG_IHDR_END = 33;
const PNG_PALETTE = 3;
const PNG_GREY_AND_ALPHA = 4;
const PNG_COLOR_AND_ALPHA = 6;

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
