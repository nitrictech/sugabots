import { pageMarkdown, plainText } from "@sugabots/docs/markdown";
import GithubSlugger from "github-slugger";
import type { MDXContent } from "mdx/types";
import { type DocGroup, docGroups } from "@/docs/nav";

/** What each page's frontmatter must say. */
interface Frontmatter {
	title: string;
	/** One sentence: the page's lede and its meta description. */
	description: string;
}

interface DocModule {
	default: MDXContent;
	frontmatter: Frontmatter;
}

/** A second-level heading, for the page's table of contents. */
export interface Heading {
	/** The anchor rehype-slug gives the heading. */
	id: string;
	text: string;
}

/** A part of a page as words to search: its opening, or what's under one of its `##` headings. */
export interface Section {
	/** The heading's anchor and words, which the opening has none of. */
	heading?: Heading;
	text: string;
}

export interface DocPage extends Frontmatter {
	slug: string;
	group: Pick<DocGroup, "title">;
	Content: MDXContent;
	headings: readonly Heading[];
	sections: readonly Section[];
	/** The page as Markdown, headed by its title and description, for readers who want to paste it elsewhere. */
	markdown: string;
}

/** The pages live in `packages/docs`, which the server reads them from too. */
const CONTENT_DIRECTORY = "../../../docs/content/";

const modules = import.meta.glob<DocModule>("../../../docs/content/*.mdx", { eager: true });
const sources = import.meta.glob<string>("../../../docs/content/*.mdx", {
	eager: true,
	query: "?raw",
	import: "default",
});

function slugFromPath(path: string) {
	return path.slice(CONTENT_DIRECTORY.length, -".mdx".length);
}

const CODE_FENCE = /^(```|~~~)/;

/** Lines that are MDX's own, such as a component's tags or an import, rather than the page's words. */
const MARKUP_LINE = /^\s*(<|import\s|export\s|\{)/;

/**
 * Markdown lines as words to search. Unlike `plainText`, it keeps
 * underscores, so names such as `DATABASE_URL` can be found.
 */
function searchText(lines: readonly string[]) {
	return (
		lines
			.filter((line) => !MARKUP_LINE.test(line))
			.join(" ")
			.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
			.replace(/[`*|>#]/g, " ")
			// A table's rule under its header row.
			.replace(/:?-{3,}:?/g, " ")
			.replace(/\s+/g, " ")
			.trim()
	);
}

/**
 * The page's `##` headings, with the ids rehype-slug gives them, and its
 * sections under them as words to search.
 */
function outline(markdown: string) {
	// rehype-slug numbers repeated headings across the whole page, so every level counts.
	const slugger = new GithubSlugger();
	const headings: Heading[] = [];
	const sections: Section[] = [];
	let heading: Heading | undefined;
	let lines: string[] = [];
	const endSection = () => sections.push({ ...(heading && { heading }), text: searchText(lines) });
	let inCodeFence = false;
	for (const line of markdown.split("\n")) {
		if (CODE_FENCE.test(line)) {
			inCodeFence = !inCodeFence;
			continue;
		}
		const match = inCodeFence ? null : /^(#{1,6})\s+(.+)$/.exec(line);
		if (!match?.[1] || !match[2]) {
			lines.push(line);
			continue;
		}
		const text = plainText(match[2]);
		const id = slugger.slug(text);
		if (match[1].length !== 2) {
			lines.push(text);
			continue;
		}
		endSection();
		heading = { id, text };
		headings.push(heading);
		lines = [];
	}
	endSection();
	return { headings, sections };
}

function loadPages(): DocPage[] {
	const pages = docGroups.flatMap((group) =>
		group.pages.map(({ slug }) => {
			const path = `${CONTENT_DIRECTORY}${slug}.mdx`;
			const module = modules[path];
			const source = sources[path];
			if (!module || source === undefined)
				throw new Error(`docs/nav.ts lists ${slug}, but ${path} is missing`);
			const body = pageMarkdown(source);
			const { title, description } = module.frontmatter;
			return {
				title,
				description,
				slug,
				group: { title: group.title },
				Content: module.default,
				...outline(body),
				markdown: `# ${title}\n\n${description}\n\n${body}`,
			};
		}),
	);
	const listed = new Set(pages.map((page) => page.slug));
	const unlisted = Object.keys(modules)
		.map(slugFromPath)
		.filter((slug) => !listed.has(slug));
	if (unlisted.length > 0)
		throw new Error(`Add these docs pages to docs/nav.ts: ${unlisted.join(", ")}`);
	return pages;
}

/** Every docs page, in reading order. */
export const docPages: readonly DocPage[] = loadPages();

export function findDocPage(slug: string) {
	return docPages.find((page) => page.slug === slug);
}

/** The pages either side of this one in reading order, for the links at its foot. */
export function neighbours(page: DocPage) {
	const index = docPages.indexOf(page);
	return { previous: docPages[index - 1], next: docPages[index + 1] };
}
