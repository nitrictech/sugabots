import preview from "#storybook/preview";
import { SpacedText } from "./spaced-text.tsx";

const meta = preview.meta({
	title: "Primitives/Spaced Text/Examples",
	component: SpacedText,
	args: { parts: ["PDF", "12.8 MB"] },
});

export const Default = meta.story({});

export const Parts = meta.story({
	name: "parts",
	args: { parts: [<strong key="type">CSV</strong>, null, undefined, false, "", "486 KB"] },
});

export const ClassName = meta.story({
	name: "className",
	args: {
		parts: ["CSV", "486 KB", "Uploaded by Maya Chen"],
		className: "block truncate",
	},
	render: (args) => (
		<div className="w-40 max-w-full">
			<SpacedText {...args} />
		</div>
	),
});
