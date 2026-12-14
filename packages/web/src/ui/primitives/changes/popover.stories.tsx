import { useRef } from "react";
import { expect, screen, waitFor } from "storybook/test";
import preview from "#storybook/preview";
import { Button } from "@/ui/primitives/button.tsx";
import {
	Popover,
	PopoverContent,
	PopoverDescription,
	PopoverHeader,
	PopoverTitle,
	PopoverTrigger,
} from "@/ui/primitives/popover.tsx";

const meta = preview.meta({
	title: "Primitives/Popover/Changes",
	tags: ["ai-generated"],
});

/** Project information opens beside the project name and returns focus to its button. */
export const SeparateAnchor = meta.story({
	render: function Render() {
		const anchor = useRef<HTMLParagraphElement>(null);

		return (
			<Popover>
				<div className="flex flex-col items-center gap-12">
					<PopoverTrigger render={<Button variant="secondary" />}>About Revenue</PopoverTrigger>
					<p ref={anchor}>Revenue</p>
				</div>
				<PopoverContent anchor={anchor}>
					<PopoverHeader>
						<PopoverTitle>About Revenue</PopoverTitle>
						<PopoverDescription>Tracks renewals and new business.</PopoverDescription>
					</PopoverHeader>
				</PopoverContent>
			</Popover>
		);
	},
	play: async ({ canvas, userEvent }) => {
		const trigger = canvas.getByRole("button", { name: "About Revenue" });
		const anchor = canvas.getByText("Revenue", { exact: true });
		await userEvent.tab();
		await expect(trigger).toHaveFocus();
		await userEvent.keyboard("{Enter}");
		const popover = await screen.findByRole("dialog", { name: "About Revenue" });

		await waitFor(async () => {
			const gap = popover.getBoundingClientRect().top - anchor.getBoundingClientRect().bottom;
			await expect(gap).toBeCloseTo(4, 0);
		});

		await userEvent.keyboard("{Escape}");
		await waitFor(() => expect(screen.queryByRole("dialog", { name: "About Revenue" })).toBeNull());
		await expect(trigger).toHaveFocus();
	},
});
