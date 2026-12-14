import { expect, waitFor } from "storybook/test";
import preview from "#storybook/preview";
import { BarChart } from "./bar-chart.tsx";

const meta = preview.meta({
	title: "Primitives/BarChart",
	component: BarChart,
	tags: ["ai-generated"],
	args: {
		label: "Files added this week",
		formatValue: (count) => `${count} files`,
		data: [
			{ label: "Monday", value: 12 },
			{ label: "Tuesday", value: 0 },
			{ label: "Wednesday", value: 7, highlighted: true },
			{ label: "Thursday", value: null },
			{ label: "Friday", value: null },
		],
	},
	decorators: [
		(Story) => (
			<div className="w-80 max-w-full">
				<Story />
			</div>
		),
	],
});

/** A measured zero is available to the keyboard. Days without a reading are skipped. */
export const PartialWeek = meta.story({
	play: async ({ canvas, userEvent }) => {
		const chart = await canvas.findByRole("img", { name: "Files added this week" });
		chart.focus();
		await userEvent.keyboard("{Home}{ArrowRight}");
		await waitFor(() => expect(canvas.getByRole("status")).toHaveTextContent("Tuesday 0 files"));
		await userEvent.keyboard("{End}");
		await waitFor(() => expect(canvas.getByRole("status")).toHaveTextContent("Wednesday 7 files"));
		await userEvent.keyboard("{Escape}");
		chart.blur();
	},
});
