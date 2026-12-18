import { expect } from "storybook/test";
import preview from "#storybook/preview";
import { Stack } from "./layout.tsx";
import { Heading } from "./typography.tsx";

const meta = preview.meta({
	title: "Primitives/Heading",
	component: Heading,
});

/** A tab title in the desktop header. */
export const PageTitle = meta.story({
	args: { level: 1, variant: "page", children: "Projects" },
});

/** The same tab title grows on a phone. */
export const TabTitle = meta.story({
	args: { level: 1, variant: "page", children: "Projects" },
	globals: { viewport: { value: "mobile1" } },
});

/** A subpage title centers between Back and the actions on a phone. */
export const SubpageTitle = meta.story({
	args: { level: 1, variant: "subpage", children: "Members" },
	globals: { viewport: { value: "mobile1" } },
});

/** The current page sits next to its ancestor links. */
export const BreadcrumbTitle = meta.story({
	args: { level: 1, variant: "breadcrumb", children: "Add connector" },
});

/** Peer sections share a heading style beneath the page title. */
export const Sections = meta.story({
	args: { level: 2, variant: "section", children: "Members" },
	render: (args) => (
		<Stack gap={4}>
			<Heading level={1} variant="toolbar">
				Workspace settings
			</Heading>
			<Heading {...args} />
			<Heading level={2} variant="section">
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
