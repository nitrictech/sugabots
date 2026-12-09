import { type ReactNode, useRef } from "react";
import { Alert } from "@/ui/alert.tsx";
import { Button } from "@/ui/button.tsx";
import {
	ResponsiveDialog,
	ResponsiveDialogBody,
	ResponsiveDialogContent,
	ResponsiveDialogFooter,
	ResponsiveDialogForm,
	ResponsiveDialogHeader,
} from "@/ui/responsive-dialog.tsx";

/**
 * A confirmation with Cancel and a red action. Cancel takes the focus, so a
 * stray Enter can't delete; nothing closes it while it works.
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
	pending: boolean;
	error?: string;
	/** Say what the button does when it isn't a deletion, e.g. "Remove". */
	confirmLabel?: string;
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
						{/* The readable red: the stock button's red text is too faint on its tint in dark mode. */}
						<Button
							type="submit"
							variant="destructive"
							className="text-destructive-text"
							disabled={pending}
						>
							{confirmLabel}
						</Button>
					</ResponsiveDialogFooter>
				</ResponsiveDialogForm>
			</ResponsiveDialogContent>
		</ResponsiveDialog>
	);
}
