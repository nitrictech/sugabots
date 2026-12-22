import { expect } from "storybook/test";
import preview from "#storybook/preview";
import {
	Field,
	FieldContent,
	FieldDescription,
	FieldError,
	FieldLabel,
} from "@/ui/primitives/field.tsx";
import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/ui/primitives/select.tsx";
import { Switch } from "@/ui/primitives/switch.tsx";
import { Textarea } from "@/ui/primitives/textarea.tsx";

const meta = preview.meta({
	title: "Primitives/Field/Combinations",
	tags: ["ai-generated"],
});

const bots = [
	{ value: "ledger", label: "Ledger" },
	{ value: "briefing", label: "Briefing" },
	{ value: "scout", label: "Scout" },
];

export const HorizontalSelect = meta.story({
	name: "Horizontal field with help text and a select",
	render: () => (
		<div className="max-w-md">
			<Field orientation="horizontal">
				<FieldContent>
					<FieldLabel htmlFor="default-bot">Default bot</FieldLabel>
					<FieldDescription id="default-bot-description">
						Prepares the monthly board update.
					</FieldDescription>
				</FieldContent>
				<Select items={bots} defaultValue="ledger">
					<SelectTrigger id="default-bot" aria-describedby="default-bot-description">
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						<SelectGroup>
							{bots.map(({ value, label }) => (
								<SelectItem key={value} value={value}>
									{label}
								</SelectItem>
							))}
						</SelectGroup>
					</SelectContent>
				</Select>
			</Field>
		</div>
	),
	play: async ({ canvas }) => {
		await expect(canvas.getByRole("combobox", { name: "Default bot" })).toHaveTextContent("Ledger");
	},
});

export const HorizontalSwitch = meta.story({
	name: "Horizontal switch with a long description",
	render: () => (
		<div className="max-w-md">
			<Field orientation="horizontal">
				<FieldContent>
					<FieldLabel htmlFor="failed-run-notices">Failed run notifications</FieldLabel>
					<FieldDescription id="failed-run-description">
						Send project members a notification when Ledger can't finish a run, so they can review
						the error before the next board update is due.
					</FieldDescription>
				</FieldContent>
				<Switch id="failed-run-notices" aria-describedby="failed-run-description" defaultChecked />
			</Field>
		</div>
	),
});

export const InvalidTextarea = meta.story({
	name: "Vertical textarea with help text and a validation error",
	render: () => (
		<div className="max-w-md">
			<Field data-invalid>
				<FieldLabel htmlFor="bot-instructions">Bot instructions</FieldLabel>
				<Textarea
					id="bot-instructions"
					aria-invalid
					aria-describedby="bot-instructions-help bot-instructions-error"
				/>
				<FieldDescription id="bot-instructions-help">
					Tell Ledger what to include in the board update.
				</FieldDescription>
				<FieldError
					errors={[{ message: "Enter instructions for Ledger." }]}
					id="bot-instructions-error"
				/>
			</Field>
		</div>
	),
});
