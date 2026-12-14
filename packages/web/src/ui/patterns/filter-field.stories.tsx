import { useState } from "react";
import { expect, waitFor, within } from "storybook/test";
import preview from "#storybook/preview";
import { FilterField } from "./filter-field.tsx";

const botNames = ["Growth Desk", "Issue Triager"];

const meta = preview.meta({
	title: "Patterns/Filter Field",
	component: FilterField,
	args: { label: "Filter bots", value: "", onChange: () => {} },
});

/** Typing narrows the list of bots. Escape restores the full list and keeps focus in the field. */
export const FilterBots = meta.story({
	render: function FilteredList(args) {
		const [query, setQuery] = useState("");
		const matches = botNames.filter((name) => name.toLowerCase().includes(query.toLowerCase()));
		return (
			<div className="max-w-72 space-y-3">
				<FilterField {...args} value={query} onChange={setQuery} />
				<ul aria-label="Matching bots">
					{matches.map((name) => (
						<li key={name}>{name}</li>
					))}
				</ul>
			</div>
		);
	},
	play: async ({ canvas, userEvent }) => {
		const field = canvas.getByRole("searchbox", { name: "Filter bots" });
		await userEvent.type(field, "growth");
		const list = within(canvas.getByRole("list", { name: "Matching bots" }));
		await waitFor(() => expect(list.getAllByRole("listitem")).toHaveLength(1));
		await expect(list.getByText("Growth Desk")).toBeVisible();
		await userEvent.keyboard("{Escape}");
		await waitFor(() => expect(list.getByText("Issue Triager")).toBeVisible());
		await expect(field).toHaveFocus();
	},
});
