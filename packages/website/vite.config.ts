import { fileURLToPath } from "node:url";
import mdx from "@mdx-js/rollup";
import rehypeShiki from "@shikijs/rehype";
import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import react from "@vitejs/plugin-react";
import rehypeSlug from "rehype-slug";
import remarkFrontmatter from "remark-frontmatter";
import remarkGfm from "remark-gfm";
import remarkMdxFrontmatter from "remark-mdx-frontmatter";
import type { ShikiTransformer } from "shiki";
import { defineConfig, normalizePath, type Plugin } from "vite";
import { viteStaticCopy } from "vite-plugin-static-copy";
import { markdownPath } from "./src/markdown.ts";
import { NOT_FOUND_PAGE_PATH, NOT_FOUND_PRERENDER_HEADER } from "./src/not-found.ts";
import { redirectsFile } from "./src/renamed-docs.ts";
import { sitePagePaths } from "./src/site-pages.ts";

/** Puts a code block's language, and any `title="…"` from its fence, on its `<pre>` for the docs' code frame. */
const codeBlockLabels: ShikiTransformer = {
	pre(node) {
		node.properties["data-language"] = this.options.lang;
		const title = /title="([^"]*)"/.exec(this.options.meta?.__raw ?? "")?.[1];
		if (title) node.properties["data-title"] = title;
	},
};

/**
 * Docs pages are MDX, compiled to JSX before the React plugin sees them. The
 * MDX plugin ignores a module's query, so `?raw` imports, which the docs use to
 * read their own source for "Copy as Markdown", are passed over here.
 */
function docsMdx(): Plugin {
	const compileMdx = mdx({
		remarkPlugins: [remarkGfm, remarkFrontmatter, remarkMdxFrontmatter],
		rehypePlugins: [
			rehypeSlug,
			[
				rehypeShiki,
				{
					// Both themes are emitted as CSS variables; styles.css picks one per colour scheme.
					themes: { light: "github-light", dark: "github-dark" },
					defaultColor: false,
					transformers: [codeBlockLabels],
				},
			],
		],
	});
	return {
		...compileMdx,
		name: "docs-mdx",
		enforce: "pre",
		transform(code, id) {
			if (id.includes("?raw")) return;
			return compileMdx.transform?.call(this, code, id);
		},
	};
}

/**
 * The files written beside the pages: the sitemap, the blog's feed, `llms.txt`
 * and each page's Markdown version for AI agents. The crawl only finds what
 * pages link to, and most of these are linked from nowhere.
 */
function textFiles() {
	return [
		"/sitemap.xml",
		"/blog/feed.xml",
		"/llms.txt",
		"/llms-full.txt",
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
		// pages listed. The docs are listed because the landing page hides its link until launch.
		// Each page is written as `<path>.html`, not `<path>/index.html`, so Cloudflare serves it
		// at the address the site links to, without redirecting to add a trailing slash. Route
		// discovery is off because it lists `/docs/` beside `/docs`, a second copy of the page.
		tanstackStart({
			pages: [
				{ path: "/" },
				{ path: "/docs" },
				{ path: "/blog" },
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
