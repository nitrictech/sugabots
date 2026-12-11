import { Trash2Icon } from "lucide-react";
import preview from "#storybook/preview";
import { Button } from "@/ui/primitives/button.tsx";

const meta = preview.meta({
	title: "Primitives/Button/Combinations",
	tags: ["ai-generated"],
});

export const SmallDestructiveWithIcon = meta.story({
	name: "Small destructive button with a leading icon",
	render: () => (
		<Button variant="destructive" size="sm">
			<Trash2Icon data-icon="inline-start" />
			Delete project
		</Button>
	),
});
