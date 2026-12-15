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

/** A tab title grows on a phone and stays compact in the desktop header. */
export const TabTitle = meta.story({
	args: { level: 1, variant: "page", children: "Projects" },
	globals: { viewport: { value: "mobile1" } },
});

/** A subpage title centers between Back and the actions on a phone. */
export const SubpageTitle = meta.story({
	args: { level: 1, variant: "subpage", children: "Members" },
	globals: { viewport: { value: "mobile1" } },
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
