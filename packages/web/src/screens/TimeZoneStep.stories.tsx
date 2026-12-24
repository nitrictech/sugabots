import { expect, fn, within } from "storybook/test";
import preview from "#storybook/preview";
import { DialogFormFrame } from "@/ui/patterns/dialog-form.tsx";
import { Dialog } from "@/ui/primitives/dialog.tsx";
import { TimeZoneStep } from "./TimeZoneStep.tsx";

const meta = preview.meta({
	title: "Views/Time Zone Step",
	component: TimeZoneStep,
	args: {
		current: "Australia/Sydney",
		onChoose: fn(),
		onBack: fn(),
	},
	decorators: [
		(Story) => (
			<Dialog open>
				<DialogFormFrame>
					<Story />
				</DialogFormFrame>
			</Dialog>
		),
	],
});

const dialogOf = (canvasElement: HTMLElement) =>
	within(canvasElement.ownerDocument.body).findByRole("dialog", { name: "Time zone" });

/**
 * Browsing a region: its zones by place, with Back to the regions, where the
 * region now names the zone chosen in it.
 */
export const BrowsingRegions = meta.story({
	play: async ({ args, canvasElement, userEvent }) => {
		const dialog = within(await dialogOf(canvasElement));
		await expect(dialog.getByRole("button", { name: "Australia Sydney" })).toBeInTheDocument();

		await userEvent.click(dialog.getByRole("button", { name: /^Asia/ }));
		await expect(
			dialog.getByRole("searchbox", { name: "Filter time zones in Asia" }),
		).toBeInTheDocument();
		await userEvent.click(dialog.getByRole("button", { name: /^Tokyo/ }));
		await userEvent.click(dialog.getByRole("button", { name: "Back" }));

		await expect(dialog.getByRole("button", { name: "Asia Tokyo" })).toBeInTheDocument();
		await userEvent.click(dialog.getByRole("button", { name: "Choose" }));
		await expect(args.onChoose).toHaveBeenCalledWith("Asia/Tokyo");
	},
});
