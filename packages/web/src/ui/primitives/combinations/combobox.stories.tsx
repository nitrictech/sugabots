import { Search as SearchIcon } from "@nitric/suga-icons";
import { expect, screen } from "storybook/test";
import preview from "#storybook/preview";
import {
	Combobox,
	ComboboxContent,
	ComboboxEmpty,
	ComboboxInput,
	ComboboxItem,
	ComboboxList,
} from "@/ui/primitives/combobox.tsx";
import { InputGroupAddon } from "@/ui/primitives/input-group.tsx";
import { Item, ItemContent, ItemDescription, ItemTitle } from "@/ui/primitives/item.tsx";

const meta = preview.meta({
	title: "Primitives/Combobox/Combinations",
	tags: ["ai-generated"],
});

const bots = [
	{ name: "Ledger", description: "Prepares month-end reports" },
	{ name: "Briefing", description: "Drafts the board update" },
	{ name: "Scout", description: "Tracks market changes" },
];

export const SearchWithDescribedOptions = meta.story({
	name: "Search icon with a title and description in each option",
	render: () => (
		<div className="max-w-sm">
			<Combobox items={bots} itemToStringValue={(bot: (typeof bots)[number]) => bot.name}>
				<ComboboxInput showTrigger={false} aria-label="Find a bot" placeholder="Find a bot">
					<InputGroupAddon>
						<SearchIcon />
					</InputGroupAddon>
				</ComboboxInput>
				{/* shadcn's "With Icon Addon" example lines the list up with the field past its icon. */}
				<ComboboxContent alignOffset={-28}>
					<ComboboxEmpty>No bots found.</ComboboxEmpty>
					<ComboboxList>
						{(bot: (typeof bots)[number]) => (
							<ComboboxItem key={bot.name} value={bot}>
								<Item size="xs">
									<ItemContent>
										<ItemTitle>{bot.name}</ItemTitle>
										<ItemDescription>{bot.description}</ItemDescription>
									</ItemContent>
								</Item>
							</ComboboxItem>
						)}
					</ComboboxList>
				</ComboboxContent>
			</Combobox>
		</div>
	),
	play: async ({ canvas, userEvent }) => {
		const input = canvas.getByRole("combobox", { name: "Find a bot" });
		await userEvent.click(input);
		await expect(screen.getByRole("option", { name: /Ledger/ })).toHaveTextContent(
			"Prepares month-end reports",
		);
	},
});
