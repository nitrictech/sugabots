import { MAX_AUTOMATION_NAME_CHARACTERS } from "@sugabots/contracts";
import { CircleAlert, Copy, Ellipsis, Pencil, Trash2 } from "lucide-react";
import { type FormEvent, type ReactNode, useId, useState } from "react";
import { failureMessage } from "@/lib/failure.ts";
import { useSaving } from "@/lib/saving.ts";
import { DeleteDialog } from "@/ui/patterns/delete-dialog.tsx";
import {
	DialogForm,
	DialogFormBody,
	DialogFormFooter,
	DialogFormHeader,
} from "@/ui/patterns/dialog-form.tsx";
import { Alert, AlertDescription, AlertTitle } from "@/ui/primitives/alert.tsx";
import { Dialog } from "@/ui/primitives/dialog.tsx";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/ui/primitives/dropdown-menu.tsx";
import { Field, FieldLabel } from "@/ui/primitives/field.tsx";
import { IconButton } from "@/ui/primitives/icon-button.tsx";
import { Input } from "@/ui/primitives/input.tsx";

/**
 * An automation's ⋯ and its menu, in its row: Rename automation and Delete for
 * those who may, with anything else, such as Duplicate, between.
 */
export function AutomationActions({
	label,
	onRename,
	onDelete,
	children,
}: {
	label: string;
	onRename?: () => void;
	onDelete?: () => void;
	children?: ReactNode;
}) {
	return (
		<DropdownMenu>
			<IconButton
				label="Automation actions"
				aria-label={label}
				shape="square"
				className="after:absolute after:inset-0"
				render={<DropdownMenuTrigger />}
			>
				<Ellipsis aria-hidden />
			</IconButton>
			<DropdownMenuContent aria-label="Automation actions" align="end" className="w-auto">
				{onRename && (
					<DropdownMenuItem onClick={onRename}>
						<Pencil aria-hidden /> Rename automation
					</DropdownMenuItem>
				)}
				{children}
				{onDelete && (
					<>
						{(onRename || children) && <DropdownMenuSeparator />}
						<DropdownMenuItem variant="destructive" onClick={onDelete}>
							<Trash2 aria-hidden /> Delete
						</DropdownMenuItem>
					</>
				)}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

/** Makes a paused copy of an automation, one at a time. */
export function DuplicateItem({
	duplicating,
	onDuplicate,
}: {
	duplicating: boolean;
	onDuplicate: () => void;
}) {
	return (
		<DropdownMenuItem disabled={duplicating} onClick={onDuplicate}>
			<Copy aria-hidden /> Duplicate
		</DropdownMenuItem>
	);
}

/** Renaming an automation. Save is off until the name changes; while saving fails, the dialog stays open and says why. */
export function RenameAutomationDialog({
	name,
	open,
	onRename,
	onClose,
}: {
	name: string;
	onRename: (name: string) => Promise<unknown>;
	open: boolean;
	onClose: () => void;
}) {
	const [draft, setDraft] = useState(name);
	const next = draft.trim();
	const { pending, failure, save } = useSaving();
	const nameId = useId();
	async function submit(event: FormEvent) {
		event.preventDefault();
		if (next && next !== name && (await save(() => onRename(next)))) onClose();
	}
	return (
		<Dialog
			open={open}
			onOpenChange={(opened) => {
				if (!opened && !pending) onClose();
			}}
		>
			<DialogForm width="compact" onSubmit={(event) => void submit(event)}>
				<DialogFormHeader title="Rename automation" />
				<DialogFormBody>
					<Field>
						<FieldLabel htmlFor={nameId}>Name</FieldLabel>
						<Input
							id={nameId}
							readOnly={pending}
							value={draft}
							onChange={(event) => setDraft(event.target.value)}
							maxLength={MAX_AUTOMATION_NAME_CHARACTERS}
							autoComplete="off"
						/>
					</Field>
					{failure !== undefined && (
						<Alert variant="destructive">
							<CircleAlert />
							<AlertTitle>Couldn't rename the automation</AlertTitle>
							<AlertDescription>{failureMessage(failure)}</AlertDescription>
						</Alert>
					)}
				</DialogFormBody>
				<DialogFormFooter
					action="Save"
					actionDisabled={pending || next === "" || next === name}
					cancelDisabled={pending}
				/>
			</DialogForm>
		</Dialog>
	);
}

/** Deleting an automation. It stays open until the automation is gone, and says why when it can't be. */
export function DeleteAutomationDialog({
	name,
	open,
	onOpenChange,
	onDelete,
}: {
	name: string;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	onDelete: () => Promise<unknown>;
}) {
	const { pending, failure, save } = useSaving();
	return (
		<DeleteDialog
			open={open}
			onOpenChange={onOpenChange}
			title={`Delete ${name}?`}
			description="It stops running. Runs already in its feed stay there."
			pending={pending}
			error={failure === undefined ? undefined : failureMessage(failure)}
			onDelete={async () => {
				if (await save(onDelete)) onOpenChange(false);
			}}
		/>
	);
}
