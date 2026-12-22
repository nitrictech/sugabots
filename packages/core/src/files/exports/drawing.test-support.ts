import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { Effect } from "effect";
import { drawingOf } from "./drawing.ts";
import { inProcessLayer } from "./implementations/in-process.ts";
import type { FontFiles } from "./pdf-fonts.ts";

const resolve = createRequire(import.meta.url).resolve;

/** The app's font files as the installed Fontsource packages hold them. */
export const installedFontFiles: FontFiles = (file) =>
	readFileSync(resolve(`${file.package}/files/${file.name}.woff`));

/** resvg's WebAssembly as the installed package holds it. */
export const installedResvgWasm = () =>
	readFileSync(join(dirname(resolve("@resvg/resvg-wasm")), "index_bg.wasm"));

/** The export renderer, drawing in the test's own isolate with the installed packages. */
export const testRendererLayer = inProcessLayer(installedFontFiles, installedResvgWasm());

/** The fonts and resvg an export renderer draws with, from the installed packages. */
export const testDrawing = await Effect.runPromise(
	drawingOf(installedFontFiles, installedResvgWasm()),
);
