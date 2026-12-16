import preview from "#storybook/preview";
import { Meter } from "./meter.tsx";

const meta = preview.meta({
	title: "Primitives/Meter/Examples",
	component: Meter,
	args: { "aria-label": "Computer disk space used", value: 60 },
	decorators: [
		(Story) => (
			<div className="w-64 max-w-full">
				<Story />
			</div>
		),
	],
});

/** Name the capacity being measured. The default range lets you pass a percentage. */
export const Default = meta.story({});

/** Set the bounds in gigabytes and include the unit in the accessible name. */
export const ValueMinMax = meta.story({
	name: "value / min / max",
	args: {
		"aria-label": "Computer disk space used in gigabytes",
		value: 12,
		min: 0,
		max: 20,
	},
	render: (args) => (
		<div className="grid gap-2">
			<p>
				{args.value} GB of {args.max} GB used
			</p>
			<Meter {...args} />
		</div>
	),
});

/** Use the warning tone when disk space is running low. */
export const Tone = meta.story({
	name: "tone",
	args: { value: 85, tone: "warning" },
});

/** A mark at 80% shows how close the current 70% reading is to the threshold. */
export const Mark = meta.story({
	name: "mark",
	args: { value: 70, mark: 80 },
});

/** Fade the meter while its reading is out of date, until it's measured again. */
export const Stale = meta.story({
	name: "stale",
	args: { stale: true },
});
