import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useSearchFilter } from "@/lib/search-filter.ts";
import { SearchField } from "@/ui/patterns/search-field.tsx";

afterEach(cleanup);

describe("useSearchFilter", () => {
	const bots = [
		{ name: "Trip Planner", handle: "trips" },
		{ name: "Inbox Sorter", handle: "rowan-mail" },
	];

	function FilteredBots() {
		const { query, setQuery, matches } = useSearchFilter(bots, (bot) => [bot.name, bot.handle]);
		return (
			<>
				<SearchField label="Search bots" value={query} onChange={setQuery} />
				<ul>
					{matches.map((bot) => (
						<li key={bot.name}>{bot.name}</li>
					))}
				</ul>
			</>
		);
	}

	it("matches what is typed in any field, ignoring case and surrounding spaces", async () => {
		render(<FilteredBots />);

		fireEvent.change(screen.getByRole("searchbox"), { target: { value: "  ROWAN " } });

		await waitFor(() =>
			expect(screen.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
				"Inbox Sorter",
			]),
		);
	});
});
