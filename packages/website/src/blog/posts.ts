import { pageMarkdown } from "@sugabots/docs/markdown";
import type { MDXContent } from "mdx/types";
import { blogLinks } from "@/blog/nav";

/** What each post's frontmatter must say. */
interface Frontmatter {
	title: string;
	/** One sentence: the post's line on the blog's index, and its meta description. */
	description: string;
}

interface PostModule {
	default: MDXContent;
	frontmatter: Frontmatter;
}

export interface BlogPost extends Frontmatter {
	slug: string;
	/** The day it was published, as `YYYY-MM-DD`. */
	published: string;
	/** About how long it takes to read, in whole minutes. */
	readingMinutes: number;
	Content: MDXContent;
	/** The post as Markdown, headed by its title, date and description, for readers who want it as text. */
	markdown: string;
}

const CONTENT_DIRECTORY = "../../content/blog/";

/** How many words a reader gets through in a minute, for a post's reading time. */
const WORDS_READ_PER_MINUTE = 230;

const modules = import.meta.glob<PostModule>("../../content/blog/*.mdx", { eager: true });
const sources = import.meta.glob<string>("../../content/blog/*.mdx", {
	eager: true,
	query: "?raw",
	import: "default",
});

/** A post's day, as the blog writes it: "27 November 2026". */
export function publishedDate(published: string) {
	return new Intl.DateTimeFormat("en-GB", {
		day: "numeric",
		month: "long",
		year: "numeric",
		timeZone: "UTC",
	}).format(new Date(`${published}T00:00:00Z`));
}

function loadPosts(): BlogPost[] {
	const posts = blogLinks.map(({ slug, published }) => {
		const path = `${CONTENT_DIRECTORY}${slug}.mdx`;
		const module = modules[path];
		const source = sources[path];
		if (!module || source === undefined)
			throw new Error(`blog/nav.ts lists ${slug}, but ${path} is missing`);
		const { title, description } = module.frontmatter;
		const body = pageMarkdown(source);
		const words = body.split(/\s+/).filter(Boolean).length;
		return {
			title,
			description,
			slug,
			published,
			readingMinutes: Math.max(1, Math.round(words / WORDS_READ_PER_MINUTE)),
			Content: module.default,
			markdown: `# ${title}\n\n${publishedDate(published)}\n\n${description}\n\n${body}`,
		};
	});
	const listed = new Set(posts.map((post) => post.slug));
	const unlisted = Object.keys(modules)
		.map((path) => path.slice(CONTENT_DIRECTORY.length, -".mdx".length))
		.filter((slug) => !listed.has(slug));
	if (unlisted.length > 0)
		throw new Error(`content/blog/ has ${unlisted.join(", ")}, which blog/nav.ts doesn't list`);
	return posts;
}

/** Every post, newest first. */
export const blogPosts: readonly BlogPost[] = loadPosts();

export function findBlogPost(slug: string) {
	return blogPosts.find((post) => post.slug === slug);
}
