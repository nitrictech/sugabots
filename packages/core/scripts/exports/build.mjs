// Bundles the export renderer Worker (`src/files/exports/render-worker.ts`) for workerd.
//
//   node packages/core/scripts/exports/build.mjs <outDir>
//
// Writes to <outDir>, which is new, empty or an earlier build's, whose files it replaces and no
// others: `export-renderer.js`, the WebAssembly it loads as
// compiled modules, every font file as a data module under `fonts/`, and
// `export-renderer.capnp`, whose `exportRenderer` constant is the Worker to
// run as a service of a workerd config. Its modules are named as the bundle
// imports them, so Wrangler takes the same files with `no_bundle` and the
// rules `CompiledWasm` for `**/*.wasm` and `Data` for `**/*.woff`. It needs Node's modules,
// which the compatibility date turns on (nodejs_compat).

import { copyFile, mkdir, readdir, readFile, rm, rmdir, writeFile } from "node:fs/promises";
import { builtinModules, createRequire } from "node:module";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { everyFontFile } from "../../src/files/exports/pdf-fonts.ts";

const COMPATIBILITY_DATE = "2026-12-16";
// Lists the files a build wrote, so the next build into the same directory removes only those.
const MANIFEST = "export-renderer.files.json";
const BUNDLE = "export-renderer.js";
// The schema file id Cap'n Proto requires of export-renderer.capnp, fixed so every build writes the same file.
const CAPNP_FILE_ID = "e7a1c0de5e5b0a75";

const outDir = process.argv[2];
if (!outDir) {
	console.error("Usage: node packages/core/scripts/exports/build.mjs <outDir>");
	process.exit(1);
}

const core = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const requireFromCore = createRequire(join(core, "package.json"));
await removeEarlierBuild(outDir);
await mkdir(join(outDir, "fonts"), { recursive: true });

/** Removes the files an earlier build wrote to `dir`; refuses a directory holding anything else. */
async function removeEarlierBuild(dir) {
	const entries = await readdir(dir).catch((error) => {
		if (error.code === "ENOENT") return [];
		throw error;
	});
	if (entries.length === 0) return;
	const written = await readFile(join(dir, MANIFEST), "utf8").then(JSON.parse, () => undefined);
	if (!written) {
		console.error(
			`${dir} holds files no export renderer build wrote; give a new or empty directory`,
		);
		process.exit(1);
	}
	for (const name of [...written, MANIFEST]) await rm(join(dir, name), { force: true });
	await rmdir(join(dir, "fonts")).catch(() => {});
}

/** Modules the bundle imports beside it, by name, and what workerd loads each as. */
const modules = new Map([[BUNDLE, "esModule"]]);

/** Copies `source` beside the bundle as `name`, loaded as `kind`, and gives the import that loads it. */
async function besideBundle(source, name, kind) {
	if (!modules.has(name)) {
		await copyFile(source, join(outDir, name));
		modules.set(name, kind);
	}
	return { path: `./${name}`, external: true };
}

const fonts = everyFontFile().map((file, index) => ({
	key: `${file.package}/${file.name}`,
	source: requireFromCore.resolve(`${file.package}/files/${file.name}.woff`),
	name: `fonts/${file.name}.woff`,
	binding: `font${index}`,
}));

const NODE_BUILTINS = new RegExp(
	`^(${builtinModules.map((name) => name.replace(/\//g, "\\/")).join("|")})$`,
);

const rendererModules = {
	name: "export-renderer-modules",
	setup(bundle) {
		// workerd's nodejs_compat serves Node's modules under `node:`, which some packages import bare.
		bundle.onResolve({ filter: NODE_BUILTINS }, ({ path }) => ({
			path: `node:${path}`,
			external: true,
		}));
		// The converter's browser build feature-detects XMLHttpRequest as it loads, which a Worker lacks;
		// its other build only tries sharp, and goes without it when the require throws.
		bundle.onResolve({ filter: /^@turbodocx\/html-to-docx$/ }, () => ({
			path: requireFromCore.resolve("@turbodocx/html-to-docx/dist/html-to-docx.esm.js"),
		}));
		bundle.onResolve({ filter: /^sugabots:resvg-wasm$/ }, () =>
			besideBundle(
				join(dirname(requireFromCore.resolve("@resvg/resvg-wasm")), "index_bg.wasm"),
				"resvg.wasm",
				"wasm",
			),
		);
		bundle.onResolve({ filter: /\.wasm$/ }, ({ path, resolveDir }) =>
			besideBundle(join(resolveDir, path), basename(path), "wasm"),
		);
		bundle.onResolve({ filter: /^sugabots:export-fonts$/ }, () => ({
			path: "export-fonts",
			namespace: "export-fonts",
		}));
		bundle.onLoad({ filter: /.*/, namespace: "export-fonts" }, async () => {
			for (const font of fonts) await besideBundle(font.source, font.name, "data");
			return {
				contents: [
					...fonts.map((font) => `import ${font.binding} from "./${font.name}";`),
					`export default {${fonts.map((font) => `${JSON.stringify(font.key)}: ${font.binding}`).join(", ")}};`,
				].join("\n"),
				loader: "js",
				resolveDir: core,
			};
		});
		bundle.onResolve({ filter: /^\.\/fonts\// }, ({ path }) => ({ path, external: true }));
	},
};

await build({
	entryPoints: [join(core, "src/files/exports/render-worker.ts")],
	outfile: join(outDir, BUNDLE),
	bundle: true,
	format: "esm",
	target: "es2024",
	platform: "browser",
	conditions: ["workerd", "worker", "browser"],
	external: ["cloudflare:workers", "node:*", "sharp"],
	// CommonJS packages in the bundle require Node's modules, which an ES module has no require for.
	banner: {
		js: 'import { createRequire } from "node:module"; const require = createRequire("/");',
	},
	plugins: [rendererModules],
	logLevel: "warning",
});

await writeFile(
	join(outDir, MANIFEST),
	JSON.stringify([...modules.keys(), "export-renderer.capnp"]),
);

const capnpModules = [...modules].map(
	([name, kind]) => `    (name = ${JSON.stringify(name)}, ${kind} = embed ${JSON.stringify(name)})`,
);
await writeFile(
	join(outDir, "export-renderer.capnp"),
	`@0x${CAPNP_FILE_ID};
using Workerd = import "/workerd/workerd.capnp";

const exportRenderer :Workerd.Worker = (
  modules = [
${capnpModules.join(",\n")}
  ],
  compatibilityDate = ${JSON.stringify(COMPATIBILITY_DATE)},
);
`,
);
