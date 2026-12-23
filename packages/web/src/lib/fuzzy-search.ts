import uFuzzy from "@leeoniya/ufuzzy";

const wordSeparators = /[^\p{L}\p{M}\p{N}']+/gu;

/**
 * `intraMode: 1` is `IntraMode.SingleError`, written as its value because uFuzzy declares it a `const enum`:
 * each word of a search may be off by one letter, missing, extra, wrong, or swapped with its neighbour.
 * The rest is uFuzzy's documented Unicode setup, with marks and digits of every script, so names in any
 * script match, not only Latin ones.
 */
const options = {
	intraMode: 1,
	unicode: true,
	interSplit: wordSeparators.source,
	intraSplit: "\\p{Ll}\\p{Lu}",
	intraBound: "\\p{L}\\p{N}|\\p{N}\\p{L}|\\p{Ll}\\p{Lu}",
	intraChars: "[\\p{L}\\p{M}\\p{N}']",
	intraContr: "'\\p{L}{1,2}\\b",
} satisfies uFuzzy.Options;
const matcher = new uFuzzy(options);

// uFuzzy repeats intraChars for every possible typo in a new query. For plain words,
// split off punctuation once so those patterns need only a cheap non-space check.
const wordMatcher = new uFuzzy({ ...options, intraChars: "\\S" });
const words = (text: string) => text.replace(wordSeparators, " ");
type QueryMode = "operators" | "words";

/** A query's first this-many words are tried in every order; each one more multiplies the work. */
const WORDS_TRIED_IN_ANY_ORDER = 3;

/**
 * The items whose fields match `query`'s words in any order, all of them for
 * an empty query. Items matching on the first field come first, best match
 * first, then those matching only on the second, and so on. In words mode,
 * punctuation separates words and a leading minus never excludes results.
 */
export function fuzzySearch<Item>(
	items: readonly Item[],
	fields: readonly ((item: Item) => string | null | undefined)[],
	query: string,
	mode: QueryMode = "operators",
): Item[] {
	if (query.trim() === "") return [...items];
	const found = new Set<number>();
	for (const field of fields) {
		for (const index of rankMatches(
			// One spelling of each accented letter, however it was typed.
			items.map((item) => (field(item) ?? "").normalize("NFC")),
			query.normalize("NFC"),
			mode,
		)) {
			found.add(index);
		}
	}
	return [...found].flatMap((index) => items[index] ?? []);
}

/** The positions in `haystack` that match `query`, best match first. */
function rankMatches(haystack: string[], query: string, mode: QueryMode): number[] {
	// uFuzzy matches words, and reads a leading "-" as "without", so a search with no letters, such as "@", or
	// a time zone offset, such as "UTC-3:30", is matched as typed.
	if (!/\p{L}/u.test(query) || /^\s*utc\s*[+-]/i.test(query)) {
		const typed = query.trim().toLowerCase();
		return haystack.flatMap((text, index) => (text.toLowerCase().includes(typed) ? [index] : []));
	}
	const [matches, info, order] =
		mode === "words"
			? wordMatcher.search(haystack.map(words), words(query), WORDS_TRIED_IN_ANY_ORDER)
			: matcher.search(haystack, query, WORDS_TRIED_IN_ANY_ORDER);
	const ranked = info && order ? order.map((position) => info.idx[position]) : matches;
	return (ranked ?? []).filter((index): index is number => index !== undefined);
}
