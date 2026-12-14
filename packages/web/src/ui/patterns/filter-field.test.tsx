import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { FilterField } from "@/ui/patterns/filter-field.tsx";

afterEach(cleanup);

describe("FilterField", () => {
	function BotFilter() {
		const [query, setQuery] = useState("");
		return <FilterField label="Filter bots" value={query} onChange={setQuery} />;
	}

	it("clears what was typed on Escape", () => {
		render(<BotFilter />);
		const field = screen.getByRole("searchbox", { name: "Filter bots" });

		fireEvent.change(field, { target: { value: "trip" } });
		fireEvent.keyDown(field, { key: "Escape" });

		expect((field as HTMLInputElement).value).toBe("");
	});
});
