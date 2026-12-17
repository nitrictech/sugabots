import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import repository from "../../package.json" with { type: "json" };
import { docPages } from "../../packages/docs/src/pages.ts";
import proof from "./package.json" with { type: "json" };

if (
	repository.catalog.effect !== proof.dependencies.effect ||
	proof.dependencies.effect !== proof.dependencies["@effect/platform-cloudflare"]
) {
	throw new Error(
		"Align the workerd adapter and Effect version with the Sugabots catalog before building",
	);
}

const common = {
	absWorkingDir: import.meta.dirname,
	bundle: true,
	format: "esm",
	platform: "node",
	target: "es2023",
	nodePaths: [resolve(import.meta.dirname, "../../packages/server/node_modules")],
	banner: {
		js: 'import {createRequire} from "node:module"; const require = createRequire(import.meta.url);',
	},
};

// Keep the stock migration entrypoint beside its migration directory, with
// the launcher's dynamic import deferred until the store check has passed.
await build({
	...common,
	entryPoints: ["serve.mjs", "../../packages/core/src/database/migrate.ts"],
	splitting: true,
	outbase: "../..",
	outdir: "dist",
	outExtension: { ".js": ".mjs" },
});

// Bundled docs have no filesystem at runtime. Parse the actual MDX once here.
await build({
	...common,
	entryPoints: ["worker.ts"],
	outfile: "dist/docker/workerd/worker.mjs",
	conditions: ["workerd", "worker"],
	mainFields: ["module", "main"],
	external: ["cloudflare:*"],
	minify: true,
	plugins: [
		{
			name: "sugabots",
			setup(plugin) {
				plugin.onResolve({ filter: /^@sugabots\/docs$/ }, () => ({
					path: "pages",
					namespace: "docs",
				}));
				plugin.onLoad({ filter: /.*/, namespace: "docs" }, () => ({
					contents: `export const docPages = ${JSON.stringify(docPages)}`,
				}));
				// The adapter and application must see the same Effect services.
				plugin.onResolve({ filter: /^effect(\/|$)/ }, ({ path }) => ({
					path: fileURLToPath(import.meta.resolve(path)),
				}));
			},
		},
	],
});
