import { Folder, Plus } from "lucide-react";
import { useState } from "react";
import { expect, fn } from "storybook/test";
import preview from "#storybook/preview";
import { Button } from "./button.tsx";
import {
	ListRow,
	RadioRow,
	RowFieldLabel,
	RowIcon,
	RowInput,
	RowTitle,
	RowValue,
} from "./list-row.tsx";
import { Surface } from "./surface.tsx";
import { Text } from "./typography.tsx";

const submitted = fn();

const meta = preview.meta({
	title: "Primitives/List Row",
	component: ListRow,
	args: { children: "Project" },
	decorators: [
		(Story) => (
			<Surface variant="card" className="max-w-md">
				<Story />
			</Surface>
		),
	],
});

/** Keep a row passive when only the trailing control acts. Use a footer action to add to the group. */
export const Actions = meta.story({
	render: () => (
		<>
			<ListRow>
				<RowIcon>
					<Folder aria-hidden size={15} />
				</RowIcon>
				<RowTitle className="flex-1">Interview notes</RowTitle>
				<Button variant="outline" onClick={fn()}>
					Share
				</Button>
			</ListRow>
			<ListRow onClick={fn()}>
				<RowIcon>
					<Plus aria-hidden size={14} />
				</RowIcon>
				<Text tone="muted" size="sm">
					Add a project
				</Text>
			</ListRow>
		</>
	),
});

/** A row with its own action has one tab stop. The current value is part of its accessible name. */
export const OpensDetails = meta.story({
	decorators: [
		(Story) => (
			<form
				onSubmit={(event) => {
					event.preventDefault();
					submitted();
				}}
			>
				<Story />
			</form>
		),
	],
	args: {
		onClick: fn(),
		children: (
			<>
				<RowTitle className="flex-1">Language</RowTitle>
				<RowValue>English</RowValue>
			</>
		),
	},
	play: async ({ args, canvas, userEvent }) => {
		submitted.mockClear();
		const action = canvas.getByRole("button", { name: "Language English" });
		await userEvent.tab();
		await expect(action).toHaveFocus();
		await userEvent.keyboard("{Enter}");
		await expect(args.onClick).toHaveBeenCalledOnce();
		await expect(submitted).not.toHaveBeenCalled();
	},
});

/** A label focuses its input. Use monospace only when the exact characters matter. */
export const Field = meta.story({
	args: {
		variant: "field",
		children: (
			<>
				<RowFieldLabel htmlFor="address">Address</RowFieldLabel>
				<RowInput mono id="address" defaultValue="https://example.com" />
			</>
		),
	},
	play: async ({ canvas, userEvent }) => {
		await userEvent.click(canvas.getByText("Address"));
		await expect(canvas.getByRole("textbox", { name: "Address" })).toHaveFocus();
	},
});

/** Give the list a name. Arrow keys move the selection and focus together. */
export const ChooseOne = meta.story({
	render: function Choices() {
		const [chosen, setChosen] = useState("Daily");
		return (
			<fieldset aria-label="Frequency">
				{["Daily", "Weekly"].map((period) => (
					<RadioRow
						key={period}
						name="frequency"
						value={period}
						checked={period === chosen}
						onChange={() => setChosen(period)}
					>
						<RowTitle className="flex-1">{period}</RowTitle>
					</RadioRow>
				))}
			</fieldset>
		);
	},
	play: async ({ canvas, userEvent }) => {
		await userEvent.click(canvas.getByText("Daily"));
		await userEvent.keyboard("{ArrowDown}");
		const weekly = canvas.getByRole("radio", { name: "Weekly" });
		await expect(weekly).toBeChecked();
		await expect(weekly).toHaveFocus();
	},
});
