import preview from "#storybook/preview";
import { Field, FieldTitle } from "@/ui/primitives/field.tsx";
import { ToggleGroup, ToggleGroupItem } from "@/ui/primitives/toggle-group.tsx";

const meta = preview.meta({
	title: "Primitives/Toggle Group/Combinations",
	tags: ["ai-generated"],
});

export const SmallOutlineInField = meta.story({
	name: "Small outline toggles in a horizontal field",
	render: () => (
		<div className="max-w-md">
			<Field orientation="horizontal">
				<FieldTitle id="report-format-label">Report format</FieldTitle>
				<ToggleGroup
					aria-labelledby="report-format-label"
					variant="outline"
					size="sm"
					defaultValue={["slides"]}
				>
					<ToggleGroupItem value="slides">Slides</ToggleGroupItem>
					<ToggleGroupItem value="notes">Notes</ToggleGroupItem>
				</ToggleGroup>
			</Field>
		</div>
	),
});
