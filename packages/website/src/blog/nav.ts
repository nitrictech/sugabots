/** A post's place on the blog: its file in `packages/website/content/blog/`, and the day it was published. */
interface BlogLink {
	slug: string;
	/** The day it was published, as `YYYY-MM-DD`. */
	published: string;
}

/**
 * The blog's posts, newest first. A post in `content/blog/` must be listed
 * here to be published. Plain data, without the posts' MDX, so
 * `vite.config.ts` can read it through `site-pages.ts`.
 */
export const blogLinks: readonly BlogLink[] = [
	{ slug: "bots-and-projects", published: "2026-11-27" },
];
