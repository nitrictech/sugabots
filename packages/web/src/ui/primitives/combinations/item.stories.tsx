import { ChevronRightIcon, FolderIcon, RotateCwIcon } from "lucide-react";
import preview from "#storybook/preview";
import {
	Item,
	ItemActions,
	ItemContent,
	ItemDescription,
	ItemMedia,
	ItemTitle,
} from "@/ui/primitives/item.tsx";
import { Switch } from "@/ui/primitives/switch.tsx";

const meta = preview.meta({
	title: "Primitives/Item/Combinations",
	tags: ["ai-generated"],
});

export const MutedLink = meta.story({
	name: "Muted link with an icon, description, and chevron",
	render: () => (
		<div className="max-w-md">
			<Item variant="muted" render={<a href="#board-update" />}>
				<ItemMedia variant="icon">
					<FolderIcon />
				</ItemMedia>
				<ItemContent>
					<ItemTitle>Board Update</ItemTitle>
					<ItemDescription>Monthly reports and review notes.</ItemDescription>
				</ItemContent>
				<ItemActions>
					<ChevronRightIcon />
				</ItemActions>
			</Item>
		</div>
	),
});

export const MutedButton = meta.story({
	name: "Muted item rendered as a button",
	render: () => (
		<div className="max-w-md">
			<Item variant="muted" render={<button type="button" />}>
				<ItemMedia variant="icon">
					<RotateCwIcon />
				</ItemMedia>
				<ItemContent>
					<ItemTitle>Retry Ledger's run</ItemTitle>
				</ItemContent>
			</Item>
		</div>
	),
});

export const LongDescriptionWithSwitch = meta.story({
	name: "Item with a long description and a switch",
	render: () => (
		<div className="max-w-md">
			<Item>
				<ItemContent>
					<ItemTitle id="run-notices-title">Run notifications</ItemTitle>
					<ItemDescription id="run-notices-description">
						Get a notification when Ledger finishes preparing the monthly board update or needs help
						from a project member.
					</ItemDescription>
				</ItemContent>
				<ItemActions>
					<Switch aria-labelledby="run-notices-title" aria-describedby="run-notices-description" />
				</ItemActions>
			</Item>
		</div>
	),
});
