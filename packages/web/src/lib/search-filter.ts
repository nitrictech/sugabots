import { useDeferredValue, useState } from "react";
import { fuzzySearch } from "@/lib/fuzzy-search.ts";

/**
 * What a `SearchField` typed into, and the items whose `fields` match it, as
 * `fuzzySearch` matches, best first. Every item matches while nothing is
 * typed. The matching trails the typing, so a long list doesn't hold a key up.
 */
export function useSearchFilter<Item>(
	items: readonly Item[],
	fields: (item: Item) => readonly (string | null | undefined)[],
): {
	query: string;
	setQuery: (query: string) => void;
	/** Whether something is typed, so the list can say no match differently from empty. */
	searching: boolean;
	matches: readonly Item[];
} {
	const [query, setQuery] = useState("");
	const deferred = useDeferredValue(query);
	const searching = deferred.trim() !== "";
	const matches = fuzzySearch(items, [(item) => fields(item).join(" ")], deferred);
	return { query, setQuery, searching, matches };
}

/** What a search that found nothing says, naming what was typed: `No models match “opus”`. */
export function noMatchesLabel(plural: string, query: string): string {
	const typed = query.trim();
	return typed === "" ? `No ${plural} match` : `No ${plural} match “${typed}”`;
}
