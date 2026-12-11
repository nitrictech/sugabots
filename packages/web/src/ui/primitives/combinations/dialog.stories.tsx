import { CircleAlertIcon } from "lucide-react";
import { expect, screen, waitFor } from "storybook/test";
import preview from "#storybook/preview";
import { Alert, AlertDescription, AlertTitle } from "@/ui/primitives/alert.tsx";
import { Button } from "@/ui/primitives/button.tsx";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "@/ui/primitives/dialog.tsx";
import { Field, FieldGroup, FieldLabel } from "@/ui/primitives/field.tsx";
import { Input } from "@/ui/primitives/input.tsx";

const meta = preview.meta({
	title: "Primitives/Dialog/Combinations",
	tags: ["ai-generated"],
});

const runSettings = [
	{ id: "automation", label: "Automation name", value: "Monthly board update" },
	{ id: "project", label: "Project", value: "Board Update" },
	{ id: "bot", label: "Bot", value: "Ledger" },
	{ id: "time-zone", label: "Time zone", value: "Australia/Sydney" },
	{ id: "report", label: "Report file", value: "board-update.md" },
	{ id: "source", label: "Source file", value: "month-end-balances.csv" },
];

export const ScrollableForm = meta.story({
	name: "Scrollable form with a footer and close button",
	render: () => (
		<Dialog>
			<DialogTrigger render={<Button variant="outline" />}>Edit automation</DialogTrigger>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>Edit automation</DialogTitle>
					<DialogDescription>
						Update how Ledger prepares the monthly board update.
					</DialogDescription>
				</DialogHeader>
				{/* The scrolling body from shadcn's Dialog "Sticky Footer" example. */}
				<form
					id="automation-settings"
					onSubmit={(event) => event.preventDefault()}
					className="-mx-4 no-scrollbar max-h-dialog-body overflow-y-auto px-4"
				>
					<FieldGroup>
						{runSettings.map(({ id, label, value }) => (
							<Field key={id}>
								<FieldLabel htmlFor={`automation-${id}`}>{label}</FieldLabel>
								<Input id={`automation-${id}`} defaultValue={value} />
							</Field>
						))}
					</FieldGroup>
				</form>
				<DialogFooter>
					<Button type="submit" form="automation-settings">
						Save changes
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	),
	play: async ({ canvas, userEvent }) => {
		await userEvent.click(canvas.getByRole("button", { name: "Edit automation" }));
		await waitFor(() => expect(screen.getByRole("button", { name: "Save changes" })).toBeVisible());
		await expect(screen.getByRole("button", { name: "Close" })).toBeVisible();
	},
});

export const SaveFailed = meta.story({
	name: "Save failure alert above the footer",
	render: () => (
		<Dialog>
			<DialogTrigger render={<Button variant="outline" />}>Edit project</DialogTrigger>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>Edit project</DialogTitle>
					<DialogDescription>Change how this project appears in the workspace.</DialogDescription>
				</DialogHeader>
				<form id="project-settings" onSubmit={(event) => event.preventDefault()}>
					<Field>
						<FieldLabel htmlFor="project-display-name">Project name</FieldLabel>
						<Input id="project-display-name" defaultValue="Board Update" />
					</Field>
				</form>
				<Alert variant="destructive">
					<CircleAlertIcon />
					<AlertTitle>Couldn't save changes</AlertTitle>
					<AlertDescription>
						A project named Board Update already exists. Choose another name and try again.
					</AlertDescription>
				</Alert>
				<DialogFooter>
					<Button type="submit" form="project-settings">
						Save changes
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	),
	play: async ({ canvas, userEvent }) => {
		await userEvent.click(canvas.getByRole("button", { name: "Edit project" }));
		await expect(screen.getByRole("alert")).toHaveTextContent("Couldn't save changes");
	},
});
