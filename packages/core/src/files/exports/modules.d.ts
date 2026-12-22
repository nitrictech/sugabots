// Modules the export renderer Worker is bundled with (`scripts/exports/build.mjs`).

declare module "cloudflare:workers" {
	import { CloudflareWorkersModule } from "@cloudflare/workers-types";
	export import WorkerEntrypoint = CloudflareWorkersModule.WorkerEntrypoint;
}

/** resvg's WebAssembly, `@resvg/resvg-wasm`'s `index_bg.wasm`, compiled by the runtime as the bundle loads. */
declare module "sugabots:resvg-wasm" {
	const wasm: import("@resvg/resvg-wasm").InitInput;
	export default wasm;
}

/** Every Fontsource file the app's fonts read (`everyFontFile`), by `<package>/<name>`. */
declare module "sugabots:export-fonts" {
	const files: Readonly<Record<string, ArrayBuffer>>;
	export default files;
}

declare module "pdfkit/standard-fonts/Helvetica" {
	const font: unknown;
	export default font;
}

declare module "mammoth/mammoth.browser.js" {
	const mammoth: typeof import("mammoth");
	export default mammoth;
}

declare module "jszip/dist/jszip.min.js" {
	const jszip: typeof import("jszip");
	export default jszip;
}
