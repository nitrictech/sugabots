import { expect } from "storybook/test";
import preview from "#storybook/preview";
import { ExpandableText } from "./expandable-text.tsx";

const summary = "Find unread receipts.\nGroup them by supplier.\nFlag charges over $500.";
const instructions = `${summary}\nInclude the invoice number.\nDraft a summary for review.`;

const meta = preview.meta({
	title: "Primitives/Expandable Text",
	component: ExpandableText,
	args: { children: instructions },
	decorators: [
		(Story) => (
			<div className="max-w-md">
				<Story />
			</div>
		),
	],
});

/** Only the extra line fades. Expand and collapse without leaving the keyboard. */
export const Overflowing = meta.story({
	play: async ({ canvas, userEvent }) => {
		const text = canvas.getByRole("paragraph");
		const toggle = await canvas.findByRole("button", { name: "Show more" });
		const lineHeight = Number.parseFloat(getComputedStyle(text).lineHeight);
		await expect(text.clientHeight).toBeGreaterThan(3 * lineHeight);
		await expect(text.clientHeight).toBeLessThan(4 * lineHeight);
		await expect(toggle).toHaveAttribute("aria-controls", text.id);
		await expect(toggle).toHaveAttribute("aria-expanded", "false");
		await userEvent.tab();
		await expect(toggle).toHaveFocus();
		await userEvent.keyboard("{Enter}");
		await expect(toggle).toHaveAccessibleName("Show less");
		await expect(toggle).toHaveAttribute("aria-expanded", "true");
		await expect(text.clientHeight).toBeGreaterThanOrEqual(5 * lineHeight);
		await userEvent.keyboard(" ");
		await expect(toggle).toHaveFocus();
		await expect(toggle).toHaveAccessibleName("Show more");
		await expect(text.clientHeight).toBeLessThan(4 * lineHeight);
	},
});

/** Short text needs no disclosure. */
export const Short = meta.story({
	args: { children: "Find unread receipts." },
	play: async ({ canvas }) => {
		await expect(canvas.queryByRole("button")).not.toBeInTheDocument();
	},
});

/** A paragraph that fills the last available line stays fully readable. */
export const ExactFit = meta.story({
	args: { children: summary },
	play: async ({ canvas }) => {
		await expect(canvas.queryByRole("button")).not.toBeInTheDocument();
	},
});

/** The full paragraph opens in place with its original line breaks. */
export const Expanded = meta.story({
	play: async ({ canvas, userEvent }) => {
		await userEvent.click(await canvas.findByRole("button", { name: "Show more" }));
		await expect(canvas.getByRole("button", { name: "Show less" })).toBeVisible();
	},
});

/** Lines that wrap on a phone count toward the preview, even without explicit line breaks. */
export const WrappedOnAPhone = meta.story({
	globals: { viewport: { value: "iphone5", isRotated: false } },
	args: {
		children:
			"Check the support inbox each morning. Group new requests by project and send me a summary of anything that needs a reply today.",
		lines: 2,
	},
	play: async ({ canvas }) => {
		await expect(await canvas.findByRole("button", { name: "Show more" })).toBeVisible();
	},
});
