import { initWasm, Resvg } from "@resvg/resvg-wasm";
import { SVG_TYPE } from "@sugabots/contracts";
import { SlidePictureExportFailed } from "@sugabots/contracts/errors/files";
import { bodyOf, imageFillingBox, layoutOf } from "@sugabots/contracts/live-slides";
import { type Frame, SLIDE_HEIGHT, SLIDE_WIDTH } from "@sugabots/contracts/slide-geometry";
import { DisplayName } from "@sugabots/errors";
import type { Node } from "@tiptap/pm/model";
import { Effect } from "effect";
import type { FontFile, FontFiles } from "./pdf-fonts.ts";
import { type ExportImage, MOST_DRAWN_SVG_BYTES } from "./render-input.ts";
import {
	contentAreaOf,
	drawnAttributesOf,
	fittedImage,
	type ImageFit,
	imageFitOf,
} from "./slide-design.ts";
import type { Size } from "./slide-layout.ts";
import { sfntOfWoff } from "./woff.ts";

/*
 * SVG images. A deck keeps an SVG as static artwork. PowerPoint draws the SVG
 * itself, but a PDF holds no SVG, and other programs that open a PowerPoint
 * file show only the PNG PowerPoint keeps beside it, so each file is given a
 * PNG of the drawing, drawn by resvg as sharp as the deck shows it. Text in
 * an SVG is drawn in the app's fonts, as resvg reads no fonts of the system.
 */

/** resvg, ready to draw, with the fonts it draws text in: made once for a renderer (`svgDrawerOf`). */
export interface SvgDrawer {
	/** The PNG of `svg`, drawn at its own width and height. Throws when it can't be read. */
	readonly png: (svg: string) => Uint8Array;
}

/** resvg's WebAssembly: the module a bundle compiled, or the bytes of its file. */
export type ResvgWasm = Parameters<typeof initWasm>[0];

/**
 * resvg, from its WebAssembly `wasm`, drawing text in the app's fonts from
 * `fontFiles`. resvg's WebAssembly is one per isolate, so only the first
 * `wasm` an isolate is given is used.
 */
export const svgDrawerOf = (wasm: ResvgWasm, fontFiles: FontFiles): Effect.Effect<SvgDrawer> =>
	Effect.promise(() => initWasm(wasm)).pipe(
		Effect.catchDefect((error) =>
			error instanceof Error && error.message.startsWith(ALREADY_INITIALIZED)
				? Effect.void
				: Effect.die(error),
		),
		Effect.as(drawerWith(fontFiles)),
	);

/** What resvg throws when an isolate's WebAssembly is already running, as a second renderer or test finds it. */
const ALREADY_INITIALIZED = "Already initialized";

function drawerWith(fontFiles: FontFiles): SvgDrawer {
	let fonts: Uint8Array[] | undefined;
	// Reading fonts takes resvg longer than most drawings, so only one with text has them.
	const fontsFor = (svg: string) => {
		if (!/<text\b/.test(svg)) return { fontBuffers: [] };
		if (!fonts) fonts = SVG_FONTS.map((file) => sfntOfWoff(fontFiles(file)));
		return { fontBuffers: fonts, ...SVG_FAMILIES };
	};
	return {
		png(svg) {
			const resvg = new Resvg(svg, { font: fontsFor(svg) });
			try {
				const rendered = resvg.render();
				try {
					return rendered.asPng();
				} finally {
					rendered.free();
				}
			} finally {
				resvg.free();
			}
		},
	};
}

/** The faces an SVG's text is drawn in, Latin, Greek and Cyrillic, upright and italic, regular and bold. */
const SVG_FONTS: readonly FontFile[] = [
	...faceFiles("@fontsource/rubik", "rubik", ["latin", "latin-ext", "cyrillic"]),
	...faceFiles("@fontsource/jetbrains-mono", "jetbrains-mono", ["latin", "latin-ext"]),
	...faceFiles("@fontsource/noto-sans", "noto-sans", ["latin", "greek"]),
];

function faceFiles(pkg: string, prefix: string, subsets: readonly string[]): FontFile[] {
	return subsets.flatMap((subset) =>
		["400-normal", "400-italic", "700-normal", "700-italic"].map((face) => ({
			package: pkg,
			name: `${prefix}-${subset}-${face}`,
		})),
	);
}

/** CSS's generic families, and text that names a family none of the fonts has, as the app's. */
const SVG_FAMILIES = {
	defaultFontFamily: "Rubik",
	sansSerifFamily: "Rubik",
	serifFamily: "Noto Sans",
	monospaceFamily: "JetBrains Mono",
};

type PictureLocation = Pick<SlidePictureExportFailed, "slideNumber" | "description">;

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
const MOST_SVG_PNG_PIXELS = PNG_PIXELS_PER_SLIDE_PIXEL ** 2 * SLIDE_WIDTH * SLIDE_HEIGHT;

/** The most pixels an SVG's PNG may be across or down, as a 4K screen is across. */
const MOST_SVG_PNG_SIDE = 3840;

/**
 * The most pixels a deck's SVGs' PNGs may have in all: 25 whole slides at
 * twice their size, about 5 seconds of drawing at the 0.4 seconds that 4
 * million pixels of a drawing of 3,000 shapes took, as measured. A deck
 * whose SVGs would take more has every PNG made smaller alike to fit.
 */
const MOST_SVG_PNG_PIXELS_PER_FILE = 25 * MOST_SVG_PNG_PIXELS;

/**
 * Time budget for the deck's SVGs, checked between pictures. resvg can't be
 * stopped partway through one: a picture's pixels are bounded above, and its
 * shapes by the limits the kept SVG was stored within.
 */
const DRAWING_SECONDS = 20;

/*
 * Memory. resvg's WebAssembly keeps the most memory it has ever held for the
 * renderer's life, in an isolate of 128 MB (`pdf.ts`), and draws a picture
 * without a pause, so one at a time across the files the renderer makes.
 * Drawing the largest PNG grew it to 15 MB, and to 39 MB with a filter over
 * the whole picture; reading the SVG takes about 15 MB more for each MiB of it,
 * as measured.
 */

/**
 * The most bytes of SVGs and their PNGs a file may hold at once, as each is
 * held until the file is written: 16 MiB, as many as 32 typical drawings, or 4
 * whole slides of noise, which PNG can't pack. Each file being rendered holds
 * its own.
 */
const MOST_SVG_BYTES_PER_FILE = 16 * 1024 * 1024;

/** How much of the picture's description to include in an export failure. */
const MAX_ERROR_DESCRIPTION_CHARACTERS = 200;

type DeckImages = ReadonlyMap<string, { readonly image: ExportImage }>;

/**
 * Renders one bounded PNG per distinct SVG at its largest placement in the
 * deck. Fails with `SlidePictureExportFailed` for the first picture that
 * can't be drawn: one that can't be read, is past `MOST_DRAWN_SVG_BYTES`,
 * or would take the deck past `DRAWING_SECONDS` or `MOST_SVG_BYTES_PER_FILE`.
 */
export const svgImagesIn = (
	drawer: SvgDrawer,
	deck: Node,
	images: DeckImages,
	blocksShownAsText?: ReadonlySet<string>,
) =>
	Effect.gen(function* () {
		const drawn = new Map<string, SvgImage>();
		const deadline = performance.now() + DRAWING_SECONDS * 1000;
		const outOfTime = () => performance.now() >= deadline;
		const planned: {
			address: string;
			source: Uint8Array;
			svg: SizedSvg;
			location: PictureLocation;
			scale: number;
		}[] = [];
		for (const [address, picture] of placedSvgs(deck, images, blocksShownAsText)) {
			const { source, location } = picture;
			if (outOfTime() || !source || source.byteLength > MOST_DRAWN_SVG_BYTES) {
				return yield* new SlidePictureExportFailed(location);
			}
			const svg = sizedSvgOf(source);
			if (!svg) return yield* new SlidePictureExportFailed(location);
			const { size } = svg;
			const shownScale = picture.placements.reduce((largest, { area, fit }) => {
				const scale = fit
					? fittedImage(size, area, fit).width / size.width
					: Math.min(1, area.width / size.width);
				return Math.max(largest, scale);
			}, 0);
			planned.push({
				address,
				source,
				location,
				svg,
				scale: pngScaleOf(size, shownScale),
			});
		}
		const pixels = planned.reduce(
			(sum, { svg, scale }) => sum + pixelsOf(svg.size) * scale ** 2,
			0,
		);
		const share = Math.min(1, Math.sqrt(MOST_SVG_PNG_PIXELS_PER_FILE / pixels));
		let bytesLeft = MOST_SVG_BYTES_PER_FILE;
		for (const { address, source, svg, location, scale } of planned) {
			bytesLeft -= source.byteLength;
			if (outOfTime() || bytesLeft < 0) return yield* new SlidePictureExportFailed(location);
			const pngSize = {
				width: Math.max(1, Math.round(svg.size.width * scale * share)),
				height: Math.max(1, Math.round(svg.size.height * scale * share)),
			};
			const png = yield* Effect.try({
				try: () => drawer.png(svg.drawnAt(pngSize)),
				catch: () => new SlidePictureExportFailed(location),
			});
			bytesLeft -= png.byteLength;
			if (bytesLeft < 0) return yield* new SlidePictureExportFailed(location);
			drawn.set(address, { svg: source, png, size: svg.size, pngSize });
		}
		return drawn;
	});

/** CSS's default viewport for an image with no intrinsic dimensions or aspect ratio. */
const DEFAULT_SIZE = { width: 300, height: 150 };

const ROOT = /<svg\b(?:[^>"']|"[^"]*"|'[^']*')*>/;
const ATTRIBUTE = /\s+([^\s=/>]+)\s*=\s*(["'])([\s\S]*?)\2/g;

/** CSS pixels per unit of each absolute length, and of font-relative ones at CSS's default 16px font. */
const CSS_PIXELS_PER_UNIT: Readonly<Record<string, number>> = {
	px: 1,
	in: 96,
	cm: 96 / 2.54,
	mm: 96 / 25.4,
	q: 96 / 101.6,
	pt: 96 / 72,
	pc: 16,
	em: 16,
	rem: 16,
	ex: 8,
	ch: 8,
};

/** A fixed SVG length in CSS pixels, which may be zero. Percentage and auto sizes depend on the surrounding slide. */
function intrinsicLength(value: string | undefined): number | undefined {
	const length =
		/^([+]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(px|in|cm|mm|q|pt|pc|em|ex|rem|ch)?$/i.exec(
			value?.trim() ?? "",
		);
	if (!length) return undefined;
	const pixels = Number(length[1]) * (CSS_PIXELS_PER_UNIT[length[2]?.toLowerCase() ?? "px"] ?? 1);
	return Number.isFinite(pixels) ? pixels : undefined;
}

/** A viewBox's width and height, when it gives a usable one. */
function viewBoxSizeOf(value: string | undefined): Size | undefined {
	const numbers = value
		?.trim()
		.split(/[\s,]+/)
		.map(Number);
	if (numbers?.length !== 4 || numbers.some((number) => !Number.isFinite(number))) return undefined;
	const [, , width = 0, height = 0] = numbers;
	return width > 0 && height > 0 ? { width, height } : undefined;
}

/** An SVG and the size the app shows it at, which it can be drawn at any size of. */
interface SizedSvg {
	/** In whole CSS pixels. */
	readonly size: Size;
	/** The SVG to draw as `pngSize`, in pixels. */
	readonly drawnAt: (pngSize: Size) => string;
}

/**
 * The SVG `bytes` with the size the app shows it at, as a browser sizes an
 * image: its root's own width and height, either one given the other by its
 * viewBox's proportions, or with only a viewBox, as wide as the slide, and
 * with neither, CSS's default. CSS on the root is left out, as an image's
 * own stylesheet doesn't size it. `undefined` without an SVG root, or with
 * a root of no width or height. The root
 * and attribute patterns expect the XML that rewriteAsStaticSvg writes, with
 * an unprefixed svg root and quoted, escaped attribute values.
 */
function sizedSvgOf(bytes: Uint8Array): SizedSvg | undefined {
	const xml = new TextDecoder().decode(bytes);
	const root = ROOT.exec(xml);
	if (!root) return undefined;
	const attributes = new Map(
		[...root[0].matchAll(ATTRIBUTE)].map((attribute) => [attribute[1], attribute[3]]),
	);
	const viewBox = viewBoxSizeOf(attributes.get("viewBox"));
	const width = intrinsicLength(attributes.get("width"));
	const height = intrinsicLength(attributes.get("height"));
	// A root of no width or height draws nothing, so the picture can't be drawn.
	if (width === 0 || height === 0) return undefined;
	const shown = shownSizeOf(width, height, viewBox);
	return {
		size: {
			width: Math.max(1, Math.round(shown.width)),
			height: Math.max(1, Math.round(shown.height)),
		},
		drawnAt(pngSize) {
			// Its own coordinates span the size it is shown at, so a root without a viewBox is given one.
			const kept = root[0].replace(ATTRIBUTE, (raw, name) =>
				name === "width" || name === "height" || (!viewBox && name === "viewBox") ? "" : raw,
			);
			const sized = kept.replace(
				/^<svg\b/,
				`<svg width="${pngSize.width}" height="${pngSize.height}"${viewBox ? "" : ` viewBox="0 0 ${shown.width} ${shown.height}"`}`,
			);
			return xml.slice(0, root.index) + sized + xml.slice(root.index + root[0].length);
		},
	};
}
interface PlacedSvg {
	/** `undefined` for an SVG too large to draw, whose bytes the renderer isn't sent. */
	source: Uint8Array | undefined;
	location: PictureLocation;
	placements: { area: Frame; fit?: ImageFit }[];
}

/** Speaker notes and blocks the writer renders as text do not need PNG fallbacks. */
function placedSvgs(deck: Node, images: DeckImages, blocksShownAsText?: ReadonlySet<string>) {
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
				const image = images.get(address)?.image;
				if (image?.contentType !== SVG_TYPE) return false;
				let picture = placed.get(address);
				if (!picture) {
					picture = {
						source: image.bytes,
						location: {
							slideNumber: index + 1,
							description: DisplayName.fromRecord(
								String(node.attrs.alt ?? "").slice(0, MAX_ERROR_DESCRIPTION_CHARACTERS),
							),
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

/** How much an SVG of `size`, shown at most at `shownScale` of it, is scaled for its PNG, within `MOST_SVG_PNG_PIXELS` and `MOST_SVG_PNG_SIDE`. */
const pngScaleOf = (size: Size, shownScale: number) =>
	Math.min(
		shownScale * PNG_PIXELS_PER_SLIDE_PIXEL,
		Math.sqrt(MOST_SVG_PNG_PIXELS / pixelsOf(size)),
		MOST_SVG_PNG_SIDE / Math.max(size.width, size.height),
	);

const pixelsOf = ({ width, height }: Size) => width * height;

/** The size, in CSS pixels, of an SVG of the root `width` and `height` given, and `viewBox`, as `sizedSvgOf` says. */
function shownSizeOf(
	width: number | undefined,
	height: number | undefined,
	viewBox: Size | undefined,
): Size {
	if (!viewBox)
		return { width: width ?? DEFAULT_SIZE.width, height: height ?? DEFAULT_SIZE.height };
	const ratio = viewBox.width / viewBox.height;
	if (width !== undefined) return { width, height: height ?? width / ratio };
	if (height !== undefined) return { width: height * ratio, height };
	// A viewBox alone supplies a ratio. Start at the full slide width so each placement can shrink to its box.
	return { width: SLIDE_WIDTH, height: SLIDE_WIDTH / ratio };
}
