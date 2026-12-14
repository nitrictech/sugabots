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

/** Apply `bg-warning` to the fill when disk space is running low. */
export const IndicatorClassName = meta.story({
	name: "indicatorClassName",
	args: { value: 85, indicatorClassName: "bg-warning" },
});

/** A mark at 80% shows how close the current 70% reading is to the threshold. */
export const Children = meta.story({
	name: "children",
	args: {
		value: 70,
		children: (
			<span
				aria-hidden
				className="absolute -top-0.5 h-2 w-px bg-muted-foreground"
				style={{ left: "80%" }}
			/>
		),
	},
});
