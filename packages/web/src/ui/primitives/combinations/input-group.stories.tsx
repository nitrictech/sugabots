import { Search as SearchIcon } from "@nitric/suga-icons";
import preview from "#storybook/preview";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/ui/primitives/input-group.tsx";
import { Kbd } from "@/ui/primitives/kbd.tsx";

const meta = preview.meta({
	title: "Primitives/Input Group/Combinations",
	tags: ["ai-generated"],
});

function BotSearch({ disabled = false }: { disabled?: boolean }) {
	return (
		<div className="max-w-sm">
			<InputGroup aria-disabled={disabled || undefined}>
				<InputGroupInput
					type="search"
					aria-label="Search bots"
					placeholder="Search bots"
					disabled={disabled}
				/>
				<InputGroupAddon align="inline-start">
					<SearchIcon />
				</InputGroupAddon>
				<InputGroupAddon align="inline-end">
					<Kbd>⌘K</Kbd>
				</InputGroupAddon>
			</InputGroup>
		</div>
	);
}

export const SearchWithShortcut = meta.story({
	name: "Search with an icon and a keyboard shortcut",
	render: () => <BotSearch />,
});

export const DisabledSearchWithShortcut = meta.story({
	name: "Disabled search with an icon and a keyboard shortcut",
	render: () => <BotSearch disabled />,
});
