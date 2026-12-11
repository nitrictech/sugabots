import { type DocPage, docPages, docsHome, MARKDOWN_MARKS, type Section } from "@/docs/pages";

/** A page search can find: the docs' home, which has no slug, or a docs page. */
export type SearchedPage = DocPage | typeof docsHome;

/** The docs' home, then every docs page, in reading order. */
export const searchedPages: readonly SearchedPage[] = [docsHome, ...docPages];

interface SearchResult {
	page: SearchedPage;
	section: Section;
	/** Words from the section around the first word searched for, when the section has any. */
	excerpt: string;
}

/** The most results a search shows, and the most of them from any one page. */
const MOST_RESULTS = 8;
const MOST_RESULTS_PER_PAGE = 3;

/** How many characters of a section to show either side of the first word found. */
const EXCERPT_BEFORE = 40;
const EXCERPT_AFTER = 110;

/** The words searched for, lower-cased, without the Markdown marks the docs' search text leaves out. */
export function searchWords(query: string) {
	return query.toLowerCase().replace(MARKDOWN_MARKS, " ").split(/\s+/).filter(Boolean);
}

/** What each word found adds to a section's score: in its page's title, for the page's opening, in its heading, or in its words. */
const TITLE_MATCH_SCORE = 8;
const HEADING_MATCH_SCORE = 5;
const TEXT_MATCH_SCORE = 1;

/**
 * How well a section matches every word: a page's title counts for its
 * opening, a heading for its section, and both above the words under them.
 * Zero when any word is missing.
 */
function score(page: SearchedPage, section: Section, words: readonly string[]) {
	const title = page.title.toLowerCase();
	const heading = section.heading?.text.toLowerCase() ?? "";
	const text = section.text.toLowerCase();
	let total = 0;
	for (const word of words) {
		const inTitle = title.includes(word);
		const inHeading = heading.includes(word);
		const inText = text.includes(word);
		if (!inTitle && !inHeading && !inText) return 0;
		if (inTitle && !section.heading) total += TITLE_MATCH_SCORE;
		if (inHeading) total += HEADING_MATCH_SCORE;
		if (inText) total += TEXT_MATCH_SCORE;
	}
	return total;
}

function excerptOf(text: string, words: readonly string[]) {
	const lower = text.toLowerCase();
	const at = words.map((word) => lower.indexOf(word)).find((index) => index >= 0) ?? 0;
	// Starts at a word's beginning, not partway through one.
	const before = Math.max(0, at - EXCERPT_BEFORE);
	const space = text.indexOf(" ", before);
	const start = before === 0 || space < 0 || space >= at ? before : space + 1;
	const end = Math.min(text.length, at + EXCERPT_AFTER);
	return `${start > 0 ? "…" : ""}${text.slice(start, end).trim()}${end < text.length ? "…" : ""}`;
}

/** The sections of the docs that have every word of `query`, best first, then in reading order. */
export function searchDocs(query: string): SearchResult[] {
	const words = searchWords(query);
	if (words.length === 0) return [];
	const scored = searchedPages.flatMap((page) =>
		page.sections
			.map((section) => ({ page, section, score: score(page, section, words) }))
			.filter((result) => result.score > 0),
	);
	// Sorting is stable, so equal scores keep the docs' reading order.
	scored.sort((a, b) => b.score - a.score);
	const perPage = new Map<SearchedPage, number>();
	const results: SearchResult[] = [];
	for (const { page, section } of scored) {
		const shown = perPage.get(page) ?? 0;
		if (shown === MOST_RESULTS_PER_PAGE) continue;
		perPage.set(page, shown + 1);
		results.push({ page, section, excerpt: excerptOf(section.text, words) });
		if (results.length === MOST_RESULTS) break;
	}
	return results;
}
