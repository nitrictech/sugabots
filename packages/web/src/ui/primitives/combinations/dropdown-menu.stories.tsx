import { Download, Trash } from "@nitric/suga-icons";
import preview from "#storybook/preview";
import { Button } from "@/ui/primitives/button.tsx";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@/ui/primitives/dropdown-menu.tsx";

const meta = preview.meta({
	title: "Primitives/Dropdown Menu/Combinations",
	tags: ["ai-generated"],
});

export const DestructiveAndDisabledItems = meta.story({
	name: "Destructive menu item with an icon beside a disabled item",
	render: () => (
		<DropdownMenu>
			<DropdownMenuTrigger render={<Button variant="outline" />}>
				Project options
			</DropdownMenuTrigger>
			{/* Approved: `w-auto` sizes a menu opened from a short trigger to its items. */}
			<DropdownMenuContent align="start" className="w-auto">
				<DropdownMenuGroup>
					<DropdownMenuItem disabled>
						<Download />
						Export project
					</DropdownMenuItem>
					<DropdownMenuItem variant="destructive">
						<Trash />
						Delete project
					</DropdownMenuItem>
				</DropdownMenuGroup>
			</DropdownMenuContent>
		</DropdownMenu>
	),
});
