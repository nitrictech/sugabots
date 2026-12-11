import { BotIcon, FolderIcon, GlobeIcon } from "lucide-react";
import preview from "#storybook/preview";
import { Field, FieldLabel } from "@/ui/primitives/field.tsx";
import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/ui/primitives/select.tsx";

const meta = preview.meta({
	title: "Primitives/Select/Combinations",
	tags: ["ai-generated"],
});

const searchLocations = [
	{ value: "workspace", label: "Workspace", icon: GlobeIcon },
	{ value: "project", label: "Board Update", icon: FolderIcon },
	{ value: "bot", label: "Ledger", icon: BotIcon },
];

export const FullWidthWithIcons = meta.story({
	name: "Full-width select in a field with icons in the options",
	render: () => (
		<div className="max-w-sm">
			<Field>
				<FieldLabel htmlFor="search-location">Search in</FieldLabel>
				<Select items={searchLocations} defaultValue="project">
					<SelectTrigger id="search-location">
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						<SelectGroup>
							{searchLocations.map(({ value, label, icon: Icon }) => (
								<SelectItem key={value} value={value}>
									<Icon />
									{label}
								</SelectItem>
							))}
						</SelectGroup>
					</SelectContent>
				</Select>
			</Field>
		</div>
	),
});
