import { projectLinks } from "@sugabots/contracts/project-links";

const headline = "Multiplayer bots on any model";

/** What the site says about itself: the hero, the page head and the link-preview image. */
export const siteMeta = {
	url: projectLinks.website,
	headline,
	title: `Sugabots | ${headline}`,
	description:
		"A place where members and bots work together. Give each team its own bots, on the models you choose. Open source and self-hosted.",
	/** Written by scripts/generate-og-image.tsx. */
	ogImagePath: "/og.png",
} as const;

/** What `/docs` says about the docs, in its page head and in its Markdown version. */
export const docsMeta = {
	title: "Sugabots docs",
	description: "How Sugabots works: bots, projects, tools and models, and how to run it yourself.",
} as const;

/** The docs home's opening, over its steps: on `/docs` and in its Markdown version. */
export const gettingStartedMeta = {
	title: "Get started",
	description: "Run Sugabots on your own computer and set up your first workspace.",
} as const;

/** What the blog's index says about the blog, in its page head and its Markdown version. */
export const blogMeta = {
	title: "Sugabots blog",
	description: "What we're changing in Sugabots, and what's coming next.",
} as const;

/**
 * A page's address on the live site. Pages are prerendered to `<path>.html`,
 * which Cloudflare serves without a trailing slash, so the address has none.
 */
export function pageUrl(pathname: string) {
	return `${siteMeta.url}${pathname.replace(/\/+$/, "") || "/"}`;
}

/** A file's address on the live site, such as `/llms.txt` or `/docs/quickstart.md`. */
export function fileUrl(path: string) {
	return `${siteMeta.url}${path}`;
}
