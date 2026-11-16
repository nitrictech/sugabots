import { Info } from "@nitric/suga-icons";
import { expect, screen } from "storybook/test";
import preview from "#storybook/preview";
import { Tip } from "@/ui/tip.tsx";
import { IconButton } from "./icon-button.tsx";

const meta = preview.meta({
	title: "Controls/Tooltip",
	component: Tip,
	tags: ["ai-generated"],
	args: { label: "Details", children: <span /> },
	render: (args) => (
		<div className="p-12">
			<Tip {...args}>
				<IconButton label="Details">
					<Info />
				</IconButton>
			</Tip>
		</div>
	),
});

/** Beneath its icon button, naming what the icon does. */
export const Below = meta.story({
	args: { defaultOpen: true },
	play: async () => {
		await expect(await screen.findByText("Details", { selector: "div" })).toBeInTheDocument();
	},
});

/** To the side, for a control at the edge of a column. */
export const Right = meta.story({
	args: { defaultOpen: true, side: "right", label: "Revenue" },
	play: async () => {
		await expect(await screen.findByText("Revenue")).toBeInTheDocument();
	},
});
