import { expect, screen, waitFor } from "storybook/test";
import preview from "#storybook/preview";
import { Button } from "@/ui/primitives/button.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/primitives/tooltip.tsx";

const meta = preview.meta({
	title: "Primitives/Tooltip/Combinations",
	tags: ["ai-generated"],
});

const disabledReason = "Choose a model for Ledger before running this automation.";

export const DisabledButton = meta.story({
	name: "Tooltip explaining a disabled button",
	render: () => (
		<div className="mt-12">
			<Tooltip>
				<TooltipTrigger
					render={<span className="inline-block w-fit" />}
					role="group"
					aria-label="Automation availability"
					aria-description={disabledReason}
					tabIndex={0}
				>
					<Button variant="outline" disabled>
						Run automation
					</Button>
				</TooltipTrigger>
				<TooltipContent role="tooltip">{disabledReason}</TooltipContent>
			</Tooltip>
		</div>
	),
	play: async ({ canvas, userEvent }) => {
		await userEvent.hover(canvas.getByRole("group", { name: "Automation availability" }));
		await waitFor(() => expect(screen.getByRole("tooltip")).toBeVisible());
	},
});
