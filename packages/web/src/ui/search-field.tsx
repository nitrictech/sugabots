import { Search } from "@nitric/suga-icons";
import { type KeyboardEvent, useDeferredValue, useState } from "react";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/ui/input-group.tsx";

/** A box to search a list by typing. Escape clears it. */
export function SearchField({
	label,
	value,
	onChange,
	placeholder = label,
	autoComplete,
	onKeyDown,
	className,
}: {
	/** Names the field for assistive technology, such as "Search models". */
	label: string;
	value: string;
	onChange: (value: string) => void;
	placeholder?: string;
	autoComplete?: string;
	/** Keys other than the Escape that clears it, such as arrows into the list it searches. */
	onKeyDown?: (event: KeyboardEvent<HTMLInputElement>) => void;
	className?: string;
}) {
	return (
		<InputGroup className={className}>
			<InputGroupAddon>
				<Search aria-hidden />
			</InputGroupAddon>
			<InputGroupInput
				type="search"
				value={value}
				onChange={(event) => onChange(event.target.value)}
				onKeyDown={(event) => {
					if (event.key !== "Escape" || value === "") return onKeyDown?.(event);
					// Clearing takes this Escape, so a dialog around the field stays open.
					event.stopPropagation();
					onChange("");
				}}
				placeholder={placeholder}
				autoComplete={autoComplete}
				aria-label={label}
			/>
		</InputGroup>
	);
}

/**
 * What a `SearchField` typed into, and the items whose `fields` hold it,
 * ignoring case and the spaces around it. Every item matches while nothing is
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
	const matches = searching ? items.filter((item) => matchesSearch(fields(item), deferred)) : items;
	return { query, setQuery, searching, matches };
}

/**
 * Whether one of `fields` holds `query`, ignoring case and the spaces around
 * it. Anything matches an empty query.
 */
export function matchesSearch(
	fields: readonly (string | null | undefined)[],
	query: string,
): boolean {
	const needle = query.trim().toLowerCase();
	return needle === "" || fields.some((field) => field?.toLowerCase().includes(needle) ?? false);
}

/** What a search that found nothing says, naming what was typed: `No models match “opus”`. */
export function noMatchesLabel(plural: string, query: string): string {
	const typed = query.trim();
	return typed === "" ? `No ${plural} match` : `No ${plural} match “${typed}”`;
}
