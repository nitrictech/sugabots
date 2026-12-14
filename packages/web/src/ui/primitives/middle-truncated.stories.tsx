import preview from "#storybook/preview";
import { MiddleTruncated } from "./middle-truncated.tsx";

const meta = preview.meta({
	title: "Primitives/Middle Truncated/Examples",
	component: MiddleTruncated,
	args: { text: "Release notes.pdf" },
});

/** A filename that fits stays intact. */
export const Default = meta.story({});

/** In a narrow row the filename shortens in the middle, keeping `.xlsx` visible. */
export const Text = meta.story({
	name: "text",
	args: { text: "Quarterly infrastructure spending and forecasts.xlsx" },
	render: (args) => (
		<div className="w-48 max-w-full">
			<MiddleTruncated {...args} />
		</div>
	),
});
