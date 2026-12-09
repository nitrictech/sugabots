import { type ReactNode, useRef } from "react";
import { Alert } from "@/ui/primitives/alert.tsx";
import { Button } from "@/ui/primitives/button.tsx";
import {
	ResponsiveDialog,
	ResponsiveDialogBody,
	ResponsiveDialogContent,
	ResponsiveDialogFooter,
	ResponsiveDialogForm,
	ResponsiveDialogHeader,
} from "@/ui/primitives/responsive-dialog.tsx";

/**
 * Confirm an irreversible action, with Cancel and a red action. Use ResponsiveDialog when the member
 * needs to enter information. Name the item in the title and explain the loss in the
 * description. Cancel takes the focus, so a stray Enter can't delete; nothing closes the dialog
 * while the action runs.
 */
export function DeleteDialog({
	open,
	onOpenChange,
	title,
	description,
	pending,
	error,
	confirmLabel = "Delete",
	onDelete,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	title: string;
	description: ReactNode;
	/** Disable both buttons and block dismissal while the request runs. */
	pending: boolean;
	/** Clear pending on failure so the member can try again. */
	error?: string;
	/** Say what the button does when it isn't a deletion, e.g. "Remove". */
	confirmLabel?: string;
	/** The screen handles the request and closes the dialog on success. */
	onDelete: () => void | Promise<void>;
}) {
	const cancel = useRef<HTMLButtonElement>(null);
	return (
		<ResponsiveDialog open={open} onOpenChange={onOpenChange}>
			<ResponsiveDialogContent width="compact" initialFocus={cancel}>
				<ResponsiveDialogHeader title={title} description={description} />
				<ResponsiveDialogForm
					onSubmit={(event) => {
						event.preventDefault();
						void onDelete();
					}}
				>
					{error && (
						<ResponsiveDialogBody>
							<Alert variant="destructive">{error}</Alert>
						</ResponsiveDialogBody>
					)}
					<ResponsiveDialogFooter busy={pending} cancelRef={cancel}>
						<Button type="submit" variant="destructive" disabled={pending}>
							{confirmLabel}
						</Button>
					</ResponsiveDialogFooter>
				</ResponsiveDialogForm>
			</ResponsiveDialogContent>
		</ResponsiveDialog>
	);
}
