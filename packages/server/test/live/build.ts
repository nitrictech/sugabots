import { builtinModules } from "node:module";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const root = here("../../../../");
const builtins = new Set(builtinModules);
const testDatabase = `${root}packages/core/src/database/testing.ts`;

/** The modules workerd loads, named relative to the bundle's directory. */
export interface LiveWorkerModules {
	readonly esModules: readonly string[];
	readonly wasm: readonly string[];
}

/**
 * Bundles `worker.ts` for workerd into `outdir`, with core's test database
 * swapped for the server object's own.
 */
export async function buildLiveWorker(outdir: string): Promise<LiveWorkerModules> {
	const { metafile } = await build({
		entryPoints: { worker: here("worker.ts") },
		outdir,
		metafile: true,
		format: "esm",
		target: "es2024",
		platform: "browser",
		conditions: ["workerd", "worker"],
		bundle: true,
		nodePaths: [
			`${root}packages/core/node_modules`,
			`${root}packages/server/node_modules`,
			`${root}node_modules`,
		],
		external: ["cloudflare:workers", "node:*"],
		// workerd compiles WebAssembly only from modules its config names.
		loader: { ".wasm": "copy" },
		logLevel: "error",
		// CommonJS dependencies require builtins, which an ES module bundle has no `require` for.
		banner: {
			js: `import { createRequire as __liveWorkerRequire } from "node:module"; const require = __liveWorkerRequire("/");`,
		},
		plugins: [
			{
				name: "live-worker",
				setup(bundle) {
					bundle.onResolve({ filter: /testing(\.ts)?$/ }, (args) => {
						const named = args.path.startsWith(".")
							? join(args.resolveDir, args.path)
							: args.path.replace("@sugabots/core/", `${root}packages/core/src/`);
						return named.replace(/(\.ts)?$/, ".ts") === testDatabase
							? { path: here("object-database.ts") }
							: undefined;
					});
					// The docs read their pages from disk as they load; a bundle has no disk.
					bundle.onLoad({ filter: /packages\/docs\/src\/pages\.ts$/ }, () => ({
						contents: "export const docPages = [];",
						loader: "ts",
					}));
					bundle.onResolve({ filter: /^[a-z_/]+$/ }, (args) =>
						builtins.has(args.path) ? { path: `node:${args.path}`, external: true } : undefined,
					);
				},
			},
		],
	});
	const outputs = Object.keys(metafile.outputs).map((path) => relative(outdir, path));
	return {
		esModules: outputs.filter((name) => name.endsWith(".js")),
		wasm: outputs.filter((name) => name.endsWith(".wasm")),
	};
}
