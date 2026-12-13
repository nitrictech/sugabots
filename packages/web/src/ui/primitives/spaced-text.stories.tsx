import preview from "#storybook/preview";
import { SpacedText } from "./spaced-text.tsx";

const meta = preview.meta({
	title: "Primitives/Spaced Text/Examples",
	component: SpacedText,
	args: { parts: ["PDF", "2.4 MB"] },
});

/** A space separates the file type and size even when copied as plain text. */
export const Default = meta.story({});

/** Mix inline markup with text. Missing details leave no extra gaps. */
export const Parts = meta.story({
	name: "parts",
	args: { parts: [<strong key="type">CSV</strong>, null, undefined, false, "", "486 KB"] },
});

/** Truncate the whole line when the details exceed the row's width. */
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
