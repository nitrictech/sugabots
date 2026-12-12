import { expect } from "storybook/test";
import preview from "#storybook/preview";
import { Stack } from "./layout.tsx";
import { Surface } from "./surface.tsx";
import { Heading, Text } from "./typography.tsx";

const meta = preview.meta({
	title: "Primitives/Surface",
	component: Surface,
});

/** Group related content under a label that also names the region. */
export const NamedSection = meta.story({
	args: {
		as: "section",
		"aria-labelledby": "access-title",
		tone: "muted",
		padding: 4,
		radius: "xl",
		className: "max-w-md",
		children: (
			<Stack gap={1}>
				<Heading id="access-title" level={2} size="base">
					Project access
				</Heading>
				<Text as="p" size="sm" tone="muted">
					Only invited members can join this project.
				</Text>
			</Stack>
		),
	},
	play: async ({ canvas }) => {
		await expect(canvas.getByRole("region", { name: "Project access" })).toBeVisible();
	},
});

/** Use a border when the region shares its parent's background. */
export const Bordered = meta.story({
	args: {
		border: true,
		padding: { x: 4, y: 3 },
		radius: "lg",
		className: "max-w-md",
		children: <Text size="sm">Last updated by Rowan Ellis</Text>,
	},
});
