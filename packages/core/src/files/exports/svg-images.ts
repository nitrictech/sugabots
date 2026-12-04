import type { FileImageType } from "@sugabots/contracts";
import { SlidePictureExportFailed } from "@sugabots/contracts/errors/files";
import { bodyOf, layoutOf } from "@sugabots/contracts/live-slides";
import { type Frame, SLIDE_HEIGHT, SLIDE_WIDTH } from "@sugabots/contracts/slide-geometry";
import { DisplayName } from "@sugabots/errors";
import type { Node } from "@tiptap/pm/model";
import { Effect } from "effect";
import type { FileDownloads } from "./downloads.ts";
import type { ExportPictureLocation } from "./render-input.ts";
import {
	contentAreaOf,
	drawnAttributesOf,
	fittedImage,
	type ImageFit,
	imageFillingBox,
	imageFitOf,
} from "./slide-design.ts";
import type { Size } from "./slide-layout.ts";

/*
 * SVG images. A deck keeps an SVG as static artwork. PowerPoint draws the SVG
 * itself, but a PDF holds no SVG, and other programs that open a PowerPoint
 * file show only the PNG PowerPoint keeps beside it, so each file is given a
 * PNG of the drawing, drawn by sharp (librsvg) as sharp as the deck shows it.
 */

export const SVG_TYPE = "image/svg+xml" satisfies FileImageType;

/** An SVG image a deck keeps, as the files draw it: the SVG, and a PNG of its drawing. */
export interface SvgImage {
	/** The stored SVG bytes embedded in PowerPoint for lossless re-import. */
	svg: Uint8Array;
	png: Uint8Array;
	/** Its size as the app shows it, in CSS pixels, which slides are laid out by. */
	size: Size;
	/** The PNG's size, in pixels. */
	pngSize: Size;
}

/**
 * How many of a PNG's pixels go across each of a slide's pixels an SVG is
 * shown across: as sharp as a screen of twice the usual density shows it,
 * and 192 to the inch on the PDF's 10-inch page.
 */
const PNG_PIXELS_PER_SLIDE_PIXEL = 2;

/** The most pixels an SVG's PNG may have: a whole slide at twice its size across and down. */
const MOST_PNG_PIXELS = PNG_PIXELS_PER_SLIDE_PIXEL ** 2 * SLIDE_WIDTH * SLIDE_HEIGHT;

/** The most pixels an SVG's PNG may be across or down, as a 4K screen is across. */
const MOST_PNG_SIDE = 3840;

/**
 * The most pixels a deck's SVGs' PNGs may have in all: 25 whole slides at
 * twice their size, about 5 seconds of drawing at the 0.4 seconds that 4
 * million pixels of a drawing of 3,000 shapes took, as measured. A deck
 * whose SVGs would take more has every PNG made smaller alike to fit.
 */
const MOST_PNG_PIXELS_PER_FILE = 25 * MOST_PNG_PIXELS;

/** A download stops if preparing the SVG fallbacks exceeds the worker's drawing time. */
const DRAWING_SECONDS = 20;

/**
 * The density librsvg reads an SVG at, as CSS reads one: 96 pixels to the
 * inch. librsvg draws it at that density over 72, so its size there is 4/3
 * of its size in CSS pixels.
 */
const CSS_DENSITY = 96;
const CSS_PIXELS_PER_PIXEL_READ = 72 / CSS_DENSITY;

/** Renders one bounded PNG per distinct SVG at its largest placement in the deck. */
export const svgImagesIn = (
	deck: Node,
	images: ReadonlyMap<string, FileDownloads.Image>,
	blocksShownAsText?: ReadonlySet<string>,
) =>
	Effect.gen(function* () {
		const drawn = new Map<string, SvgImage>();
		if (![...images.values()].some((image) => image.contentType === SVG_TYPE)) return drawn;
		const { default: sharp } = yield* Effect.promise(() => import("sharp"));
		const deadline = performance.now() + DRAWING_SECONDS * 1000;
		const secondsLeft = () => Math.ceil((deadline - performance.now()) / 1000);
		const planned: {
			address: string;
			source: Uint8Array;
			rasterInput: Uint8Array;
			location: ExportPictureLocation;
			size: Size;
			scale: number;
		}[] = [];
		for (const [address, picture] of placedSvgs(deck, images, blocksShownAsText)) {
			const seconds = secondsLeft();
			if (seconds <= 0) return yield* new SlidePictureExportFailed(picture.location);
			const rasterInput = sizedAsShown(picture.source);
			const { width, height } = yield* Effect.tryPromise({
				try: () =>
					sharp(rasterInput, { density: CSS_DENSITY, limitInputPixels: false })
						.timeout({ seconds })
						.metadata(),
				catch: () => new SlidePictureExportFailed(picture.location),
			});
			if (!width || !height) return yield* new SlidePictureExportFailed(picture.location);
			const size = { width: cssPixelsOf(width), height: cssPixelsOf(height) };
			const shownScale = picture.placements.reduce((largest, { area, fit }) => {
				const scale = fit
					? fittedImage(size, area, fit).width / size.width
					: Math.min(1, area.width / size.width);
				return Math.max(largest, scale);
			}, 0);
			planned.push({
				address,
				source: picture.source,
				location: picture.location,
				rasterInput,
				size,
				scale: pngScaleOf(size, shownScale),
			});
		}
		const pixels = planned.reduce((sum, { size, scale }) => sum + pixelsOf(size) * scale ** 2, 0);
		const share = Math.min(1, Math.sqrt(MOST_PNG_PIXELS_PER_FILE / pixels));
		for (const { address, source, rasterInput, location, size, scale } of planned) {
			const seconds = secondsLeft();
			if (seconds <= 0) return yield* new SlidePictureExportFailed(location);
			const pngSize = {
				width: Math.max(1, Math.round(size.width * scale * share)),
				height: Math.max(1, Math.round(size.height * scale * share)),
			};
			const png = yield* Effect.tryPromise({
				try: () =>
					sharp(rasterInput, { density: CSS_DENSITY, limitInputPixels: false })
						.resize(pngSize.width, pngSize.height, { fit: "fill" })
						.timeout({ seconds })
						.png()
						.toBuffer(),
				catch: () => new SlidePictureExportFailed(location),
			});
			drawn.set(address, { svg: source, png, size, pngSize });
		}
		return drawn;
	});

/** CSS's default viewport for an image with no intrinsic dimensions or aspect ratio. */
const DEFAULT_SIZE = { width: 300, height: 150 };

const ROOT = /<svg\b(?:[^>"']|"[^"]*"|'[^']*')*>/;
const ATTRIBUTE = /\s+([^\s=/>]+)\s*=\s*(["'])([\s\S]*?)\2/g;
const CSS_DIMENSION = /(?:^|[;{"])\s*(?:width|height)\s*:/i;

/** A fixed SVG length for the raster viewport. Percentage and auto sizes depend on the surrounding slide. */
function intrinsicLength(value: string | undefined): string | undefined {
	const length =
		/^([+]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(px|in|cm|mm|q|pt|pc|em|ex|rem|ch)?$/i.exec(
			value?.trim() ?? "",
		);
	return length ? `${length[1]}${length[2] ?? "px"}` : undefined;
}

/**
 * An embedded SVG takes its intrinsic dimensions from its root attributes. Give librsvg
 * that viewport when it draws the PNG, including when a stylesheet sizes the root.
 */
function sizedAsShown(svg: Uint8Array): Uint8Array {
	const xml = new TextDecoder().decode(svg);
	const root = ROOT.exec(xml);
	if (!root) return svg;
	const attributes = new Map(
		[...root[0].matchAll(ATTRIBUTE)].map((attribute) => [attribute[1], attribute[3]]),
	);
	const width = intrinsicLength(attributes.get("width"));
	const height = intrinsicLength(attributes.get("height"));
	const viewBox = attributes.has("viewBox");
	const rasterWidth =
		width ?? (viewBox && height ? "auto" : `${viewBox ? SLIDE_WIDTH : DEFAULT_SIZE.width}px`);
	const rasterHeight = height ?? (viewBox ? "auto" : `${DEFAULT_SIZE.height}px`);
	if (width && height && !CSS_DIMENSION.test(xml)) return svg;

	// Keep the chart's stylesheet and selectors intact. Override only the root's sizing for this rasterization.
	const viewport = `width:${rasterWidth} !important;height:${rasterHeight} !important`;
	const sized = attributes.has("style")
		? root[0].replace(ATTRIBUTE, (raw, name, quote, value) =>
				name === "style" ? ` style=${quote}${value};${viewport}${quote}` : raw,
			)
		: root[0].replace(/\/?>$/, (close) => ` style="${viewport}"${close}`);
	return new TextEncoder().encode(
		xml.slice(0, root.index) + sized + xml.slice(root.index + root[0].length),
	);
}

/**
 * The whole CSS pixels a length librsvg reads as `pixelsRead` is. librsvg
 * gives a length in whole pixels of 3/4 of a CSS pixel, so it is off by up to
 * 3/8 of a CSS pixel, and rounding gives back a length of whole CSS pixels
 * exactly.
 */
const cssPixelsOf = (pixelsRead: number) =>
	Math.max(1, Math.round(pixelsRead * CSS_PIXELS_PER_PIXEL_READ));

interface PlacedSvg {
	source: Uint8Array;
	location: ExportPictureLocation;
	placements: { area: Frame; fit?: ImageFit }[];
}

/** Speaker notes and blocks the writer renders as text do not need PNG fallbacks. */
function placedSvgs(
	deck: Node,
	images: ReadonlyMap<string, FileDownloads.Image>,
	blocksShownAsText?: ReadonlySet<string>,
) {
	const placed = new Map<string, PlacedSvg>();
	for (const [index, slide] of deck.children.entries()) {
		const fit = imageFitOf(layoutOf(slide));
		for (const box of bodyOf(slide).children) {
			const area = contentAreaOf(drawnAttributesOf(box));
			const filling = imageFillingBox(box);
			box.descendants((node) => {
				if (blocksShownAsText?.has(node.type.name)) return false;
				if (node.type.name !== "image" || typeof node.attrs.src !== "string") return true;
				const address = node.attrs.src;
				const image = images.get(address);
				if (image?.contentType !== SVG_TYPE) return false;
				let picture = placed.get(address);
				if (!picture) {
					picture = {
						source: image.bytes,
						location: {
							slideNumber: index + 1,
							description: DisplayName.fromRecord(String(node.attrs.alt ?? "")),
						},
						placements: [],
					};
					placed.set(address, picture);
				}
				picture.placements.push(node === filling ? { area, fit } : { area });
				return false;
			});
		}
	}
	return placed;
}

/** How much an SVG of `size`, shown at most at `shownScale` of it, is scaled for its PNG, within `MOST_PNG_PIXELS` and `MOST_PNG_SIDE`. */
const pngScaleOf = (size: Size, shownScale: number) =>
	Math.min(
		shownScale * PNG_PIXELS_PER_SLIDE_PIXEL,
		Math.sqrt(MOST_PNG_PIXELS / pixelsOf(size)),
		MOST_PNG_SIDE / Math.max(size.width, size.height),
	);

const pixelsOf = ({ width, height }: Size) => width * height;
