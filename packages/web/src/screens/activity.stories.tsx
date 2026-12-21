import { expect } from "storybook/test";
import preview from "#storybook/preview";
import { ActivityCollapsible } from "./activity.tsx";

const meta = preview.meta({
	title: "Product/Activity",
	component: ActivityCollapsible,
	tags: ["ai-generated"],
	args: {
		summary: "Searched for release notes",
		children: "Linear's changelog, its blog, and a forum thread about the release.",
	},
});

/** A completed step can be opened from the keyboard. */
export const Lines = meta.story({
	play: async ({ canvas, userEvent }) => {
		const trigger = canvas.getByRole("button", {
			name: "Searched for release notes",
			expanded: false,
		});
		trigger.focus();
		await userEvent.keyboard("{Enter}");
		await expect(trigger).toHaveAttribute("aria-expanded", "true");
		await expect(await canvas.findByText(/a forum thread about the release/)).toBeVisible();
	},
});

/** The member can close a group while the bot is still working on it. */
export const Current = meta.story({
	args: { current: true, summary: "Using Files", children: "Reading the release checklist" },
	play: async ({ canvas, userEvent }) => {
		const trigger = canvas.getByRole("button", { name: "Using Files", expanded: true });
		await expect(canvas.getByText("Reading the release checklist")).toBeVisible();
		trigger.focus();
		await userEvent.keyboard(" ");
		await expect(trigger).toHaveAttribute("aria-expanded", "false");
		await expect(trigger).toHaveFocus();
	},
});
