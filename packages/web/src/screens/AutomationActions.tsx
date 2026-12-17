import { MAX_AUTOMATION_NAME_CHARACTERS } from "@sugabots/contracts";
import { CircleAlert, Copy, Ellipsis, Pencil, Trash2 } from "lucide-react";
import {
	type ComponentProps,
	type FormEvent,
	type ReactNode,
	type Ref,
	useId,
	useRef,
	useState,
} from "react";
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
import { Button } from "@/ui/primitives/button.tsx";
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
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/primitives/tooltip.tsx";
import { AutomationNameInput } from "./AutomationNameInput.tsx";

/**
 * An open automation's name, which those who may rename it click to rename in
 * place, with its ⋯ beside it and anything else its menu holds, such as
 * Duplicate, as `children`.
 */
export function AutomationTitle({
	name,
	onRename,
	onDelete,
	children,
}: {
	name: string;
	onRename?: (name: string) => Promise<unknown>;
	onDelete?: () => void;
	children?: ReactNode;
}) {
	const [editing, setEditing] = useState<{ name: string; from: "title" | "menu" }>();
	const titleButton = useRef<HTMLButtonElement>(null);
	const actionsButton = useRef<HTMLButtonElement>(null);
	const input = useRef<HTMLInputElement>(null);

	let title = <span className="min-w-0 truncate">{name}</span>;
	if (editing !== undefined && onRename) {
		title = (
			<span className="min-w-0">
				<AutomationNameInput
					input={input}
					initialName={editing.name}
					onRename={onRename}
					onFinish={(returnFocus) => {
						setEditing(undefined);
						if (!returnFocus) return;
						const trigger = editing.from === "title" ? titleButton : actionsButton;
						requestAnimationFrame(() => {
							if (document.activeElement === document.body) trigger.current?.focus();
						});
					}}
				/>
			</span>
		);
	} else if (onRename) {
		title = (
			<Tooltip>
				<TooltipTrigger
					closeOnClick
					render={
						<Button
							ref={titleButton}
							variant="ghost"
							className="min-w-0 shrink"
							aria-label={`${name}, rename automation`}
							onClick={() => setEditing({ name, from: "title" })}
						>
							<span className="truncate">{name}</span>
						</Button>
					}
				/>
				<TooltipContent side="bottom">Rename automation</TooltipContent>
			</Tooltip>
		);
	}
	if (!onRename && !onDelete) return title;
	return (
		<span className="flex min-w-0 items-center gap-1.5">
			{title}
			<AutomationActions
				label="Automation actions"
				inHeader
				buttonRef={actionsButton}
				finalFocus={editing !== undefined ? input : undefined}
				onRename={onRename && (() => setEditing({ name, from: "menu" }))}
				onDelete={onDelete}
			>
				{children}
			</AutomationActions>
		</span>
	);
}

/**
 * An automation's ⋯ and its menu, the same in its row and on its page: Rename
 * automation and Delete for those who may, with anything else, such as
 * Duplicate, between.
 */
export function AutomationActions({
	label,
	inHeader = false,
	buttonRef,
	finalFocus,
	onRename,
	onDelete,
	children,
}: {
	label: string;
	inHeader?: boolean;
	/** The ⋯ itself, which an open automation's title returns focus to once a rename ends. */
	buttonRef?: Ref<HTMLButtonElement>;
	finalFocus?: ComponentProps<typeof DropdownMenuContent>["finalFocus"];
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
				floatsOnPhone={inHeader}
				className={inHeader ? undefined : "after:absolute after:inset-0"}
				render={<DropdownMenuTrigger ref={buttonRef} />}
			>
				<Ellipsis aria-hidden />
			</IconButton>
			<DropdownMenuContent
				aria-label="Automation actions"
				align="end"
				className="w-auto"
				finalFocus={finalFocus}
			>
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
export function RenameAutomationForm({
	name,
	onRename,
	onRenamed,
}: {
	name: string;
	onRename: (name: string) => Promise<unknown>;
	onRenamed: () => void;
}) {
	const [draft, setDraft] = useState(name);
	const next = draft.trim();
	const { pending, failure, save } = useSaving();
	const nameId = useId();
	async function submit(event: FormEvent) {
		event.preventDefault();
		if (await save(() => onRename(next))) onRenamed();
	}
	return (
		<DialogForm width="compact" onSubmit={(event) => void submit(event)}>
			<DialogFormHeader title="Rename automation" />
			<DialogFormBody>
				<Field>
					<FieldLabel htmlFor={nameId}>Name</FieldLabel>
					<Input
						id={nameId}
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
