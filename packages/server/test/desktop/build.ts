import { builtinModules } from "node:module";
import { build } from "esbuild";

const builtins = new Set(builtinModules);

/** Bundles the fixture's two workers into `dist`, for `config.capnp`. */
export function buildWorkers() {
	return build({
		entryPoints: {
			viewer: new URL("viewer.worker.ts", import.meta.url).pathname,
			desktop: new URL("desktop.worker.ts", import.meta.url).pathname,
		},
		outdir: new URL("dist", import.meta.url).pathname,
		format: "esm",
		target: "es2024",
		platform: "browser",
		conditions: ["workerd", "worker"],
		bundle: true,
		external: ["cloudflare:workers", "node:*"],
		logLevel: "warning",
		// CommonJS dependencies `require` Node's built-ins, which an ES module has no `require` for.
		banner: {
			js: `import { createRequire } from "node:module"; const require = createRequire("/");`,
		},
		plugins: [
			{
				name: "fixture-imports",
				setup(build) {
					build.onResolve({ filter: /operations\/registry(\.ts)?$/ }, () => ({
						path: new URL("registry.stub.ts", import.meta.url).pathname,
					}));
					build.onResolve({ filter: /^[a-z_/]+$/ }, ({ path }) =>
						builtins.has(path) ? { path: `node:${path}`, external: true } : undefined,
					);
				},
			},
		],
	});
}
