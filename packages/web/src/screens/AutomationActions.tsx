import { CircleAlert, Copy, Ellipsis, Pencil, Play, Trash } from "@nitric/suga-icons";
import { MAX_AUTOMATION_NAME_CHARACTERS } from "@sugabots/contracts";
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
import type { RenderStageHeading } from "@/shell/Stage.tsx";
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
import { HeaderTitle } from "@/ui/primitives/header-title.tsx";
import { IconButton } from "@/ui/primitives/icon-button.tsx";
import { Input } from "@/ui/primitives/input.tsx";
import { Row } from "@/ui/primitives/layout.tsx";
import { AutomationNameInput } from "./AutomationNameInput.tsx";

type StartRunAction = { start: () => void; pending: boolean };

/** Rename an open automation from its title or its actions menu. */
export function AutomationTitle({
	renderHeading,
	subtitle,
	name,
	run,
	onRename,
	onDelete,
	children,
}: {
	renderHeading: RenderStageHeading;
	/** The owner when the editable title takes the place of the breadcrumb on a phone. */
	subtitle?: string;
	name: string;
	/** On a phone, Start a run shares the page's actions menu. */
	run?: StartRunAction;
	onRename: (name: string) => Promise<unknown>;
	onDelete: () => void;
	children?: ReactNode;
}) {
	const [editing, setEditing] = useState<{ name: string; from: "title" | "menu" }>();
	const titleButton = useRef<HTMLButtonElement>(null);
	const actionsButton = useRef<HTMLButtonElement>(null);
	const input = useRef<HTMLInputElement>(null);

	const title = editing ? (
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
	) : (
		<HeaderTitle
			ref={titleButton}
			{...(subtitle ? { variant: "glass", subtitle } : { variant: "inline" })}
			title={name}
			label={`${name}, rename automation`}
			tooltip="Rename"
			onClick={() => setEditing({ name, from: "title" })}
		/>
	);
	return (
		<Row gap={1.5} className="min-w-0 max-md:flex-1 max-md:justify-between">
			{renderHeading(title)}
			<AutomationActions
				label="Automation actions"
				inHeader
				buttonRef={actionsButton}
				run={run}
				finalFocus={editing !== undefined ? input : undefined}
				onRename={() => setEditing({ name, from: "menu" })}
				onDelete={onDelete}
			>
				{children}
			</AutomationActions>
		</Row>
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
	run,
	onRename,
	onDelete,
	children,
}: {
	label: string;
	inHeader?: boolean;
	/** The ⋯ itself, which an open automation's title returns focus to once a rename ends. */
	buttonRef?: Ref<HTMLButtonElement>;
	finalFocus?: ComponentProps<typeof DropdownMenuContent>["finalFocus"];
	run?: StartRunAction;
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
				{run && (
					<DropdownMenuItem disabled={run.pending} onClick={run.start}>
						<Play aria-hidden /> Start a run
					</DropdownMenuItem>
				)}
				{onRename && (
					<DropdownMenuItem onClick={onRename}>
						<Pencil aria-hidden /> Rename automation
					</DropdownMenuItem>
				)}
				{children}
				{onDelete && (
					<>
						{(run || onRename || children) && <DropdownMenuSeparator />}
						<DropdownMenuItem variant="destructive" onClick={onDelete}>
							<Trash aria-hidden /> Delete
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
