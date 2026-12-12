import { type ReactNode, useRef } from "react";
import { Alert } from "@/ui/primitives/alert.tsx";
import { Dialog } from "@/ui/primitives/dialog.tsx";
import {
	DialogChoice,
	DialogChoiceHeader,
	DialogChoices,
} from "@/ui/primitives/dialog-choices.tsx";
import { DialogPanel } from "@/ui/primitives/dialog-panel.tsx";

/**
 * Confirm an irreversible action. Use DialogForm when the member needs to enter information.
 * Name the item in the title and explain the loss in the description. Cancel gets initial
 * focus. Keep the dialog open until the action succeeds, and show any error above the buttons.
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
		<Dialog
			open={open}
			onOpenChange={(nextOpen) => {
				if (!pending) onOpenChange(nextOpen);
			}}
		>
			{/* Cancel takes the focus so a stray Enter can't delete. */}
			<DialogPanel radius="3xl" initialFocus={cancel} className="sm:max-w-96">
				<form
					className="contents"
					onSubmit={(event) => {
						event.preventDefault();
						if (!pending) void onDelete();
					}}
				>
					<DialogChoiceHeader title={title} description={description}>
						{error && (
							<Alert variant="destructive" className="mt-2 text-left">
								{error}
							</Alert>
						)}
					</DialogChoiceHeader>
					<DialogChoices>
						<DialogChoice ref={cancel} disabled={pending} onClick={() => onOpenChange(false)}>
							Cancel
						</DialogChoice>
						<DialogChoice type="submit" tone="destructive" disabled={pending}>
							{confirmLabel}
						</DialogChoice>
					</DialogChoices>
				</form>
			</DialogPanel>
		</Dialog>
	);
}
