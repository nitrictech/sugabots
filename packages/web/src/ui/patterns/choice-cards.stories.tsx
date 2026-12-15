import { useState } from "react";
import { expect, fn } from "storybook/test";
import preview from "#storybook/preview";
import { Text } from "@/ui/primitives/typography.tsx";
import { ChoiceCards } from "./choice-cards.tsx";

const meta = preview.meta({
	title: "Patterns/Choice Cards",
	component: ChoiceCards,
	tags: ["ai-generated"],
	args: {
		label: "Who can join?",
		value: "private",
		onChange: fn(),
		options: [
			{ value: "public", title: "Public", description: "Anyone in the workspace can join." },
			{ value: "private", title: "Private", description: "Invite members to join." },
		],
	},
	render: function Choices(args) {
		const [value, setValue] = useState(args.value);
		return (
			<ChoiceCards
				{...args}
				value={value}
				onChange={(next) => {
					setValue(next);
					args.onChange(next);
				}}
			/>
		);
	},
});

/** Short choices sit side by side when there is room. */
export const Access = meta.story({});

/** Stacked choices can show which provider is in use while the member picks another. */
export const Stacked = meta.story({
	args: {
		label: "Provider",
		value: "e2b",
		stacked: true,
		options: [
			{
				value: "e2b",
				title: (
					<>
						E2B
						<Text size="xs" weight="normal" tone="muted">
							In use
						</Text>
					</>
				),
				description: "Run code in a sandbox.",
			},
			{ value: "daytona", title: "Daytona", description: "Use a development environment." },
		],
	},
	play: async ({ args, canvas, userEvent }) => {
		await expect(canvas.getByRole("radio", { name: /E2B.*In use/ })).toBeChecked();
		await userEvent.click(canvas.getByText("Daytona"));
		await expect(canvas.getByRole("radio", { name: /Daytona/ })).toBeChecked();
		await expect(args.onChange).toHaveBeenCalledWith("daytona");
	},
});

/** A long bot name in the reason keeps both choices in view on a phone. */
export const DisabledOnAPhone = meta.story({
	globals: { viewport: { value: "iphone12", isRotated: false } },
	args: {
		disabled: true,
		description:
			"Remove the private bot CustomerResearchSummarizerProductionDeploymentAustraliaSoutheast before making this project public.",
	},
	play: async ({ args, canvas }) => {
		const group = canvas.getByRole("radiogroup", { name: "Who can join?" });
		await expect(group).toHaveAccessibleDescription(args.description);
		await expect(canvas.getByRole("radio", { name: /Public/ })).toHaveAttribute(
			"aria-disabled",
			"true",
		);
		await expect(group.getBoundingClientRect().right).toBeLessThanOrEqual(window.innerWidth);
	},
});
