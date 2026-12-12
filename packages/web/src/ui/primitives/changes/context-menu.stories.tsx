import { useRef } from "react";
import { expect, screen, waitFor } from "storybook/test";
import preview from "#storybook/preview";
import {
	ContextMenu,
	ContextMenuContent,
	ContextMenuItem,
	ContextMenuTrigger,
} from "@/ui/primitives/context-menu.tsx";

const meta = preview.meta({
	title: "Primitives/Context Menu/Changes",
	tags: ["ai-generated"],
});

/** A menu opened on the slide surface can be positioned beside the selected box. */
export const SeparateAnchor = meta.story({
	render: function Render() {
		const anchor = useRef<HTMLParagraphElement>(null);

		return (
			<ContextMenu>
				<ContextMenuTrigger className="flex flex-col items-center gap-12">
					<p>Quarterly results slide</p>
					<p ref={anchor}>Revenue chart</p>
				</ContextMenuTrigger>
				<ContextMenuContent anchor={anchor} side="bottom" align="center" alignOffset={0}>
					<ContextMenuItem>Copy chart</ContextMenuItem>
				</ContextMenuContent>
			</ContextMenu>
		);
	},
	play: async ({ canvas, userEvent }) => {
		const slide = canvas.getByText("Quarterly results slide");
		const anchor = canvas.getByText("Revenue chart");
		await userEvent.pointer({ target: slide, keys: "[MouseRight]" });
		const menu = await screen.findByRole("menu");

		await waitFor(async () => {
			const menuBounds = menu.getBoundingClientRect();
			const anchorBounds = anchor.getBoundingClientRect();
			await expect(menuBounds.top).toBeCloseTo(anchorBounds.bottom, 0);
			await expect(menuBounds.x + menuBounds.width / 2).toBeCloseTo(
				anchorBounds.x + anchorBounds.width / 2,
				0,
			);
		});
	},
});
