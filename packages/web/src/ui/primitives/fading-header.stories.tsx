import preview from "#storybook/preview";
import { FadingHeader } from "./fading-header.tsx";
import { Stack } from "./layout.tsx";
import { Heading, Text } from "./typography.tsx";

const meta = preview.meta({
	title: "Primitives/Fading Header",
	component: FadingHeader,
	parameters: { layout: "fullscreen" },
});

/** The first line passes under the fade. The next line is fully visible. */
export const OverText = meta.story({
	args: {
		children: (
			<Heading level={1} variant="subpage">
				Activity
			</Heading>
		),
	},
	render: (args) => (
		<>
			<FadingHeader {...args} className="flex h-14 items-center" />
			<div className="px-4">
				<Stack gap={3}>
					<Text>Sam added the first draft.</Text>
					<Text>Jo updated the launch date.</Text>
				</Stack>
			</div>
		</>
	),
});
