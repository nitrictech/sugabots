import { gzipSync } from "node:zlib";
import { builtinModules, createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { writeFile } from "node:fs/promises";
import { build } from "esbuild";
import { docPages } from "../packages/docs/src/pages.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const builtins = new Set(builtinModules);

// The registry fills in missing names, capabilities, context lengths and
// prices. Avoid parsing the full models.dev snapshot in every isolate.
function modelSnapshot() {
	const {generatedAt,providers} = createRequire(resolve(root,"packages/core/package.json"))("@opencode-ai/models/snapshot");
	const registry = {};
	for(const [id,{api,models}] of Object.entries(providers)){
		const entries = {};
		for(const [name,model] of Object.entries(models)){
			entries[name] = { name:model.name, tool_call:model.tool_call, reasoning:model.reasoning,
				modalities:model.modalities, limit:{context:model.limit?.context}, cost:model.cost };
		}
		registry[id] = {api, models:entries};
	}
	return `export const generatedAt = ${JSON.stringify(generatedAt)}; export const providers = JSON.parse(${JSON.stringify(JSON.stringify(registry))});`;
}

/** The identical ES module runs in a deployed Worker and in workerd.
 * Read MDX at build time, before the worker loses filesystem access.
 */
export async function buildWorker(outdir, options = {}) {
	const {metafile, outputFiles} = await build({
		absWorkingDir: root,
		entryPoints: {
			worker: options.development ? "packages/demo/src/worker.ts" : "packages/server/src/worker.ts",
			gateway: "packages/server/src/gateway.ts",
		},
		outdir: resolve(outdir),
		platform: "node", format: "esm",
		mainFields: ["module", "main"],
		conditions: ["workerd", "worker"],
		bundle: true, target: "es2024",
		external: ["cloudflare:*"],
		minify: !options.debug,
		metafile: true,
		write: false,
		banner: {
			js: 'import {createRequire as createWorkerdRequire} from "node:module"; const require = createWorkerdRequire(import.meta.url);',
		},
		plugins: [{
			name:"workerd",
			setup(plugin) {
				plugin.onResolve({filter:/^@opencode-ai\/models\/snapshot$/}, () => ({path:"snapshot", namespace:"models"}));
				plugin.onLoad({filter:/.*/,namespace:"models"}, () => ({contents:modelSnapshot()}));
				plugin.onResolve({ filter: /^[a-z][a-z_0-9\/]+$/ }, ({path}) =>
					builtins.has(path) ? {path:"node:"+path, external:true} : undefined,
				);
				plugin.onResolve({filter:/^@sugabots\/docs$/}, () => ({path:"pages", namespace:"docs"}));
				plugin.onLoad({filter:/.*/,namespace:"docs"}, () => ({
					contents: `export const docPages = ${JSON.stringify(docPages)}`,
				}));
			},
		}],
	});
	for(const file of outputFiles){
		await writeFile(file.path, file.contents);
		console.log(`Built ${file.path} (${file.contents.byteLength} bytes, ${gzipSync(file.contents).byteLength} gzip)`);
	}
	if(options.debug) await writeFile(resolve(outdir, "meta.json"), JSON.stringify(metafile));
	return metafile;
}

if(import.meta.main){
	const { mkdir } = await import("node:fs/promises");
	const dir=resolve(root,"dist");
	await mkdir(dir,{recursive:true});
	await buildWorker(dir, {debug: process.argv.includes("--debug"), development: process.argv.includes("--development")});
}
