import preview from "#storybook/preview";
import { ComparisonBar } from "./comparison-bar.tsx";
import { Row, Stack } from "./layout.tsx";
import { Text } from "./typography.tsx";

const meta = preview.meta({
	title: "Primitives/ComparisonBar",
	component: ComparisonBar,
	tags: ["ai-generated"],
	args: { max: 24, value: 18 },
});

/** Use the same maximum for every row and keep the exact values visible. */
export const FileCounts = meta.story({
	render: ({ max, value }) => (
		<Stack gap={3} className="w-72 max-w-full">
			<Row gap={3}>
				<Text size="sm">Images</Text>
				<ComparisonBar value={max} max={max} className="flex-1" />
				<Text size="sm">{max}</Text>
			</Row>
			<Row gap={3}>
				<Text size="sm">Reports</Text>
				<ComparisonBar value={value} max={max} className="flex-1" />
				<Text size="sm">{value}</Text>
			</Row>
		</Stack>
	),
});
