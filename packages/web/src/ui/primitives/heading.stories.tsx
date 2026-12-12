import { expect } from "storybook/test";
import preview from "#storybook/preview";
import { Stack } from "./layout.tsx";
import { Heading } from "./typography.tsx";

const meta = preview.meta({
	title: "Primitives/Heading",
	component: Heading,
});

/** The page heading can be compact without changing its level. */
export const PageTitle = meta.story({
	args: { level: 1, size: "3xl", children: "Workspace settings" },
});

/** Two sections have the same rank even when one is visually quieter. */
export const Sections = meta.story({
	args: { level: 2, size: "lg", children: "Members" },
	render: (args) => (
		<Stack gap={4}>
			<Heading level={1}>Workspace settings</Heading>
			<Heading {...args} />
			<Heading level={2} size="sm">
				Pending invitations
			</Heading>
		</Stack>
	),
	play: async ({ canvas }) => {
		await expect(
			canvas.getByRole("heading", { name: "Pending invitations", level: 2 }),
		).toBeVisible();
	},
});
