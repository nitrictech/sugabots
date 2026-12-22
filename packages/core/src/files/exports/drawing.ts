import { Effect } from "effect";
import { appFonts, type FontFiles, type Fonts } from "./pdf-fonts.ts";
import { type ResvgWasm, type SvgDrawer, svgDrawerOf } from "./svg-images.ts";

/** What a renderer keeps for its life to draw files with: the app's fonts, and resvg to draw SVGs. */
export interface Drawing {
	readonly fonts: Fonts;
	readonly svgs: SvgDrawer;
}

/** A drawing kit reading fonts from `fontFiles` and drawing SVGs with resvg's WebAssembly `resvgWasm`. */
export const drawingOf = (fontFiles: FontFiles, resvgWasm: ResvgWasm): Effect.Effect<Drawing> =>
	Effect.map(svgDrawerOf(resvgWasm, fontFiles), (svgs) => ({ fonts: appFonts(fontFiles), svgs }));
