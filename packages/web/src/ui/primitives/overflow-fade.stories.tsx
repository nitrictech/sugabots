import { useId, useState } from "react";
import { expect, waitFor } from "storybook/test";
import preview from "#storybook/preview";
import { Button } from "./button.tsx";
import { Stack } from "./layout.tsx";
import { OverflowFade } from "./overflow-fade.tsx";
import { Text } from "./typography.tsx";

const summary = "Find unread receipts.\nGroup them by supplier.\nFlag charges over $500.";
const instructions = `${summary}\nInclude the invoice number.\nDraft a summary for review.`;

const meta = preview.meta({
	title: "Primitives/Overflow Fade",
	component: OverflowFade,
	args: { children: instructions },
	decorators: [
		(Story) => (
			<div className="max-w-md whitespace-pre-wrap">
				<Story />
			</div>
		),
	],
	render: function Preview(args) {
		const [expanded, setExpanded] = useState(false);
		const [overflowing, setOverflowing] = useState(false);
		const id = useId();
		return (
			<Stack gap={2}>
				<section aria-label="Preview" id={id}>
					<OverflowFade {...args} expanded={expanded} onOverflowChange={setOverflowing} />
				</section>
				{overflowing && (
					<Button
						variant="ghost"
						aria-expanded={expanded}
						aria-controls={id}
						onClick={() => setExpanded(!expanded)}
					>
						{expanded ? "Show less" : "Show more"}
					</Button>
				)}
			</Stack>
		);
	},
});

/** The consumer owns the disclosure and keeps it available while the preview is open. */
export const Disclosure = meta.story({
	play: async ({ canvas, userEvent }) => {
		const text = canvas.getByRole("region", { name: "Preview" });
		const toggle = await canvas.findByRole("button", { name: "Show more" });
		const lineHeight = Number.parseFloat(getComputedStyle(text).lineHeight);
		await expect(text.clientHeight).toBeGreaterThan(3 * lineHeight);
		await expect(text.clientHeight).toBeLessThan(4 * lineHeight);
		await expect(toggle).toHaveAttribute("aria-controls", text.id);
		await userEvent.tab();
		await expect(toggle).toHaveFocus();
		await userEvent.keyboard("{Enter}");
		await expect(toggle).toHaveAccessibleName("Show less");
		await expect(toggle).toHaveAttribute("aria-expanded", "true");
		await expect(text.clientHeight).toBeGreaterThanOrEqual(5 * lineHeight);
		await userEvent.keyboard(" ");
		await expect(toggle).toHaveFocus();
		await expect(toggle).toHaveAccessibleName("Show more");
	},
});

/** A preview that fits never obscures its last line. */
export const ExactFit = meta.story({
	args: { children: summary },
	play: async ({ canvas }) => {
		const text = canvas.getByRole("region", { name: "Preview" });
		await expect(text).toHaveTextContent("Flag charges over $500.");
		await expect(canvas.queryByRole("button")).toBeNull();
		await expect(text.clientHeight).toBeCloseTo(
			3 * Number.parseFloat(getComputedStyle(text).lineHeight),
			0,
		);
	},
});

/** The preview can contain structured rows. Keep interactive controls outside the clipped region. */
export const Structured = meta.story({
	args: {
		children: (
			<Stack gap={1}>
				<Text weight="semibold">Send a message</Text>
				<Text>To the account team</Text>
				<Text>Subject: Renewal reminders</Text>
				<Text>Include a list of the customers due to renew and their owners.</Text>
			</Stack>
		),
	},
	play: async ({ canvas, userEvent }) => {
		const preview = canvas.getByRole("region", { name: "Preview" });
		const toggle = await canvas.findByRole("button", { name: "Show more" });
		const height = preview.clientHeight;
		await userEvent.click(toggle);
		await waitFor(() => expect(preview.clientHeight).toBeGreaterThan(height));
	},
});
