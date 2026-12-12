import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { SearchField } from "@/ui/patterns/search-field.tsx";

afterEach(cleanup);

describe("SearchField", () => {
	function Search() {
		const [query, setQuery] = useState("");
		return <SearchField label="Search bots" value={query} onChange={setQuery} />;
	}

	it("clears what was typed on Escape", () => {
		render(<Search />);
		const field = screen.getByRole("searchbox", { name: "Search bots" });

		fireEvent.change(field, { target: { value: "trip" } });
		fireEvent.keyDown(field, { key: "Escape" });

		expect((field as HTMLInputElement).value).toBe("");
	});
});
