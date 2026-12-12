import { expect } from "storybook/test";
import preview from "#storybook/preview";
import { Row, Stack } from "./layout.tsx";
import { StatusBadge, StatusMessage } from "./status.tsx";

const meta = preview.meta({
	title: "Primitives/Status",
	component: StatusBadge,
	args: { children: "Connected" },
});

/** Use a short, explicit label even when the status has a color. */
export const States = meta.story({
	render: (args) => (
		<Row gap={2} wrap>
			<StatusBadge {...args} />
			<StatusBadge tone="off">Off</StatusBadge>
			<StatusBadge tone="failed">Didn't answer</StatusBadge>
		</Row>
	),
});

/** Use StatusMessage after a check. A failure needs immediate attention. */
export const CheckResults = meta.story({
	render: () => (
		<Stack gap={2} className="max-w-64">
			<StatusMessage variant="success">Provider responded</StatusMessage>
			<StatusMessage variant="error">
				The provider didn't respond. Check its address and try again.
			</StatusMessage>
		</Stack>
	),
	play: async ({ canvas }) => {
		await expect(canvas.getByRole("status")).toHaveTextContent("Provider responded");
		await expect(canvas.getByRole("alert")).toHaveTextContent("Check its address and try again.");
	},
});
