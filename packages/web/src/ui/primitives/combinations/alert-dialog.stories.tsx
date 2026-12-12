import { CircleAlertIcon } from "lucide-react";
import { expect, screen } from "storybook/test";
import preview from "#storybook/preview";
import { Alert, AlertDescription, AlertTitle } from "@/ui/primitives/alert.tsx";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
	AlertDialogTrigger,
} from "@/ui/primitives/alert-dialog.tsx";
import { Button } from "@/ui/primitives/button.tsx";

const meta = preview.meta({
	title: "Primitives/Alert Dialog/Combinations",
	tags: ["ai-generated"],
});

export const DeletionPending = meta.story({
	name: "Deletion pending with both buttons disabled",
	render: () => (
		<AlertDialog defaultOpen>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>Deleting Board Update</AlertDialogTitle>
					<AlertDialogDescription>
						Removing the project's chats and files from the workspace.
					</AlertDialogDescription>
				</AlertDialogHeader>
				<AlertDialogFooter>
					<AlertDialogCancel disabled>Cancel</AlertDialogCancel>
					<AlertDialogAction variant="destructive" disabled>
						Deleting…
					</AlertDialogAction>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	),
	play: async () => {
		await expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
		await expect(screen.getByRole("button", { name: "Deleting…" })).toBeDisabled();
	},
});

export const RetryFailed = meta.story({
	name: "Retry confirmation with a failure alert",
	render: () => (
		<AlertDialog>
			<AlertDialogTrigger render={<Button variant="outline" />}>Retry run</AlertDialogTrigger>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>Retry Ledger's run?</AlertDialogTitle>
					<AlertDialogDescription>
						Ledger will run the monthly Board Update automation again.
					</AlertDialogDescription>
				</AlertDialogHeader>
				<Alert variant="destructive">
					<CircleAlertIcon />
					<AlertTitle>Couldn't retry this run</AlertTitle>
					<AlertDescription>
						OpenRouter didn't accept the workspace's API key. A workspace admin can update it in
						Models.
					</AlertDescription>
				</Alert>
				<AlertDialogFooter>
					<AlertDialogCancel>Cancel</AlertDialogCancel>
					<AlertDialogAction>Try again</AlertDialogAction>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	),
	play: async ({ canvas, userEvent }) => {
		await userEvent.click(canvas.getByRole("button", { name: "Retry run" }));
		await expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't retry this run");
	},
});
