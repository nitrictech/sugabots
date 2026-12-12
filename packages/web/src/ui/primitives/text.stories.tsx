import preview from "#storybook/preview";
import { Text } from "./typography.tsx";

const meta = preview.meta({
	title: "Primitives/Text",
	component: Text,
});

/** Emphasize a name without interrupting a sentence. */
export const Inline = meta.story({
	args: { weight: "semibold", children: "Interview notes" },
	render: (args) => (
		<Text as="p">
			You renamed the chat to <Text {...args} />.
		</Text>
	),
});

/** Put supporting detail in a quieter paragraph. */
export const SupportingText = meta.story({
	args: {
		as: "p",
		size: "sm",
		tone: "muted",
		children: "Only members of this project can read its chats.",
	},
});
