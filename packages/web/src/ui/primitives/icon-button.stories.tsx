import { Settings2 } from "lucide-react";
import { fn } from "storybook/test";
import preview from "#storybook/preview";
import { IconButton } from "./icon-button.tsx";

const meta = preview.meta({
	title: "Primitives/Icon Button/Examples",
	component: IconButton,
	tags: ["ai-generated"],
	args: {
		label: "Workspace settings",
		children: <Settings2 size={16} strokeWidth={1.75} />,
		onClick: fn(),
	},
	argTypes: {
		variant: { control: "select", options: ["ghost", "secondary", "destructive"] },
		size: { control: "select", options: ["icon-xs", "icon-sm", "icon", "icon-lg"] },
	},
});

/** Ghost keeps secondary actions compact while retaining a label and tooltip. */
export const Ghost = meta.story({});

export const Disabled = meta.story({ args: { disabled: true } });
