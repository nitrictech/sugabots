import { build } from "esbuild";

const { metafile } = await build({
	stdin: {
		contents: 'export { default, Workspace, Chat } from "./worker.ts";',
		resolveDir: import.meta.dirname,
	},
	outfile: "dist/worker.js",
	format: "esm",
	target: "es2024",
	platform: "browser",
	conditions: ["workerd", "worker"],
	bundle: true,
	minify: true,
	external: ["cloudflare:workers", "node:async_hooks"],
	metafile: true,
	logLevel: "info",
});
const postgres = Object.keys(metafile.inputs).filter((path) =>
	/\/(pg|postgres|@effect\/sql-pg|drizzle-orm)\//.test(path),
);
if (postgres.length) throw new Error(`Unexpected database dependencies: ${postgres.join(", ")}`);
