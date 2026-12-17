import preview from "#storybook/preview";
import { Stack } from "./layout.tsx";
import { Heading, Text } from "./typography.tsx";

const meta = preview.meta({
	title: "Primitives/Stack",
	component: Stack,
});

/** Use a small gap to keep a title and its description together. */
export const ProjectSummary = meta.story({
	args: {
		gap: 1,
		children: (
			<>
				<Heading level={2}>Customer research</Heading>
				<Text as="p" size="sm" tone="muted">
					Interview notes and feedback from members.
				</Text>
			</>
		),
	},
});

/** A wider outer gap separates groups without a margin on the last item. */
export const Groups = meta.story({
	args: {
		gap: 6,
		children: (
			<>
				<Stack gap={1}>
					<Text size="sm" tone="muted">
						Project
					</Text>
					<Text weight="medium">Customer research</Text>
				</Stack>
				<Stack gap={1}>
					<Text size="sm" tone="muted">
						Default bot
					</Text>
					<Text weight="medium">Interview assistant</Text>
				</Stack>
			</>
		),
	},
});
