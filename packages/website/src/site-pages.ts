import { blogLinks } from "./blog/nav.ts";
import { docGroups } from "./docs/nav.ts";

/**
 * Every page on the site, for the sitemap and for the build to write each
 * page's Markdown version. Built from the docs' and the blog's lists, which
 * import no MDX, so `vite.config.ts` can import them too.
 */
export const sitePagePaths: readonly string[] = [
	"/",
	"/docs",
	...docGroups.flatMap((group) => group.pages.map(({ slug }) => `/docs/${slug}`)),
	"/blog",
	...blogLinks.map(({ slug }) => `/blog/${slug}`),
];
