import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, normalizePath, type Plugin } from "vite";
import { viteStaticCopy } from "vite-plugin-static-copy";
import { docsMdx } from "./docs-mdx.ts";
import { firstDocPage } from "./src/docs/nav.ts";
import { markdownPath } from "./src/markdown.ts";
import { NOT_FOUND_PAGE_PATH, NOT_FOUND_PRERENDER_HEADER } from "./src/not-found.ts";
import { redirectsFile } from "./src/renamed-docs.ts";
import { sitePagePaths } from "./src/site-pages.ts";

/**
 * The files written beside the pages: the sitemap, `llms.txt`, the docs' index
 * `/docs.md` and each page's Markdown version for AI agents. No page links to them, so the crawl can't
 * find them.
 */
function textFiles() {
	return [
		"/sitemap.xml",
		"/llms.txt",
		"/llms-full.txt",
		"/docs.md",
		...sitePagePaths.map(markdownPath),
	].map((path) => ({ path }));
}

/** Writes `_redirects` beside the built files, for Cloudflare to read. */
function redirects(): Plugin {
	return {
		name: "redirects",
		applyToEnvironment: (environment) => environment.name === "client",
		generateBundle() {
			this.emitFile({ type: "asset", fileName: "_redirects", source: redirectsFile() });
		},
	};
}

export default defineConfig({
	resolve: { tsconfigPaths: true },
	server: {
		// Portless passes both; see packages/web/vite.config.ts for why $HOST matters.
		port: Number(process.env.PORT) || 3000,
		host: process.env.HOST || "localhost",
	},
	plugins: [
		tailwindcss(),
		docsMdx(),
		// Every page is rendered to static HTML at build time, found by following links from the
		// pages listed. The docs' first page is listed because the landing page hides its link
		// until launch. Each page is written as `<path>.html`, not `<path>/index.html`, so
		// Cloudflare serves it at the address the site links to, without redirecting to add a
		// trailing slash. Route discovery is off because it lists `/docs/` beside `/docs`.
		tanstackStart({
			pages: [
				{ path: "/" },
				{ path: `/docs/${firstDocPage.slug}` },
				{
					path: NOT_FOUND_PAGE_PATH,
					prerender: { headers: { [NOT_FOUND_PRERENDER_HEADER]: "true" } },
				},
				...textFiles(),
			],
			prerender: {
				enabled: true,
				crawlLinks: true,
				failOnError: true,
				autoSubfolderIndex: false,
				autoStaticPathsDiscovery: false,
				// `/docs` only redirects to the docs' first page, which the Worker does before any
				// file is read, so a copy of that page saved as `/docs` would never be served.
				filter: ({ path }) => path !== "/docs",
			},
		}),
		react(),
		redirects(),
		// The logo and icons belong to `@sugabots/avatars`. They are copied to the root as files,
		// because search engines and favicon services fetch an icon by URL and skip one inlined
		// into the page.
		viteStaticCopy({
			targets: [
				{
					src: avatarsAsset("sugabots-logo.svg"),
					dest: ".",
					rename: { stripBase: true, name: "favicon.svg" },
				},
				{ src: avatarsAsset("app-icons/*"), dest: ".", rename: { stripBase: true } },
			],
		}),
	],
});

function avatarsAsset(exportPath: string): string {
	return normalizePath(fileURLToPath(import.meta.resolve(`@sugabots/avatars/${exportPath}`)));
}
