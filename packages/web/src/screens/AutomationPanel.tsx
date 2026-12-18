import {
	type Automation,
	type ChatDetails,
	MAX_AUTOMATION_INSTRUCTIONS_CHARACTERS,
} from "@sugabots/contracts";
import { ChevronRight, Play } from "lucide-react";
import { type FormEvent, type ReactNode, useId, useState } from "react";
import { useAutomationActions, useAutomations } from "@/lib/automations.ts";
import { useAutomationControls } from "@/lib/chats.ts";
import { failureMessage } from "@/lib/failure.ts";
import { SIDE_BY_SIDE, useMediaQuery } from "@/lib/media.ts";
import {
	type ResourceOwner,
	resourcePermissions,
	resourceProjectId,
	useLeadBot,
	useNavigateToOwnerPage,
} from "@/lib/resource-owner.tsx";
import { useSaving } from "@/lib/saving.ts";
import { type CloseStage, Stage } from "@/shell/Stage.tsx";
import {
	DialogForm,
	DialogFormBody,
	DialogFormFooter,
	DialogFormHeader,
} from "@/ui/patterns/dialog-form.tsx";
import { SettingsGroup, SettingsRow } from "@/ui/patterns/settings-page.tsx";
import { Alert } from "@/ui/primitives/alert.tsx";
import { Button } from "@/ui/primitives/button.tsx";
import { Dialog } from "@/ui/primitives/dialog.tsx";
import { ExpandableText } from "@/ui/primitives/expandable-text.tsx";
import { Field, FieldDescription } from "@/ui/primitives/field.tsx";
import { IconButton } from "@/ui/primitives/icon-button.tsx";
import { Row, Stack } from "@/ui/primitives/layout.tsx";
import { Surface } from "@/ui/primitives/surface.tsx";
import { Switch } from "@/ui/primitives/switch.tsx";
import { Textarea } from "@/ui/primitives/textarea.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/primitives/tooltip.tsx";
import { Heading, Text } from "@/ui/primitives/typography.tsx";
import { useCommittedDraft } from "@/ui/primitives/use-committed-draft.ts";
import { AutomationTitle, DeleteAutomationDialog, DuplicateItem } from "./AutomationActions.tsx";
import {
	buildAutomationCopy,
	InstructionsCard,
	instructionsNote,
	type PlacedAutomation,
} from "./AutomationEditor.tsx";
import { automationOutcome, RUN_OUTCOME_LABELS, RunStatus } from "./AutomationRun.tsx";
import {
	buildTriggerDraft,
	TriggerDialog,
	type TriggerSection,
	TriggersGroup,
} from "./AutomationTriggers.tsx";
import { WebhookGroups } from "./AutomationWebhook.tsx";
import { SidePanel } from "./SidePanel.tsx";

/** What the panel reads of how the automation stands. */
type PanelStanding = Pick<
	NonNullable<ChatDetails["automation"]>,
	"id" | "projectId" | "state" | "pausedAfterFailures"
>;

/** What the panel has open over the page, if anything. */
type PanelDialog =
	| { kind: "instructions" }
	/** A trigger, by its id. */
	| { kind: "trigger"; triggerId: string }
	/** A new routine, or another new trigger. */
	| { kind: "new_trigger"; section: TriggerSection }
	| { kind: "delete" };

/**
 * An automation beside its feed, set up in place: whether it is on, what it
 * is told, what starts it, and where its results go, then Start a run. Its
 * name renames it in place, and the ⋯ beside it renames, duplicates or deletes
 * it. Somebody who may not manage its bot's or project's automations sees it
 * without being able to change it.
 *
 * With `page` it is the automation's own page rather than beside its feed:
 * opened large under its breadcrumb, with whether it runs and Start a run in
 * its header, and its instructions written straight into.
 */
export function AutomationPanel({
	owner,
	chatId,
	standing,
	onClose,
	page,
}: {
	/** The bot or project whose automation it is. */
	owner: ResourceOwner;
	/** Its feed, refreshed when it changes; undefined where it is shown without one. */
	chatId: string | undefined;
	/** How the automation stands, as its feed knows it. */
	standing: PanelStanding;
	/** Closes it beside the feed, or closes its page as a stage is closed. */
	onClose: CloseStage;
	/** As the automation's own page, under `navigation`, its breadcrumb. */
	page?: { navigation: ReactNode };
}) {
	const projectId = resourceProjectId(owner);
	const may = resourcePermissions(owner);
	// The bot that runs it, which its instructions are written to.
	const runner = useLeadBot(owner);
	const automations = useAutomations(projectId).data;
	const automation = automations?.find((one) => one.id === standing.id);
	const controls = useAutomationControls(chatId, standing);
	const actions = useAutomationActions();
	const navigateToOwnerPage = useNavigateToOwnerPage();
	const [dialog, setDialog] = useState<PanelDialog>();
	// Pausing and Start a run go through the feed's own controls, so why they failed is kept here.
	const [controlFailure, setControlFailure] = useState<unknown>();
	const mayManage = may.manageAutomations;
	const active = standing.state === "enabled";
	// An admin restricting another member's personal bot may pause its automations, and nothing more.
	const mayToggle = mayManage || (may.pauseAutomations && active);
	const close = () => setDialog(undefined);

	async function control(work: () => Promise<unknown>) {
		setControlFailure(undefined);
		try {
			await work();
		} catch (error) {
			setControlFailure(error);
		}
	}

	async function duplicate(original: Automation) {
		const created = await actions.create.mutateAsync({
			projectId,
			json: buildAutomationCopy(original, automations?.map(({ name }) => name) ?? []),
		});
		await navigateToOwnerPage(owner, { page: "automation", automationId: created.automation.id });
	}

	const name = automation?.name ?? "Automation";
	const title =
		mayManage && automation ? (
			<AutomationTitle
				key={automation.id}
				name={automation.name}
				onRename={controls.rename}
				onDelete={() => setDialog({ kind: "delete" })}
			>
				<DuplicateItem
					duplicating={actions.create.isPending || actions.update.isPending || controls.pending}
					onDuplicate={() => void control(() => duplicate(automation))}
				/>
			</AutomationTitle>
		) : (
			name
		);

	// Why the switch is held, shown in the panel and read with the switch.
	const toggleHeldReason = mayToggle
		? undefined
		: may.pauseAutomations
			? "Only someone who may change this automation can turn it back on."
			: "Only someone who may change this automation can turn it on or off.";
	const toggleHeldReasonId = useId();
	const stateSwitch = (
		<Tooltip disabled={!mayToggle}>
			<TooltipTrigger
				render={
					// On a wrapper, because a disabled switch receives no pointer events.
					<span className="inline-flex shrink-0">
						<Switch
							aria-label="Automation on"
							aria-describedby={toggleHeldReason && toggleHeldReasonId}
							checked={active}
							disabled={!mayToggle || controls.pending}
							onCheckedChange={(on) => void control(() => controls.setPaused(!on))}
						/>
					</span>
				}
			/>
			<TooltipContent side="top">
				{active ? "Pause automation" : "Resume automation"}
			</TooltipContent>
		</Tooltip>
	);

	const asPage = page !== undefined;
	const settings = (
		<>
			{actions.update.error && (
				<Alert variant="destructive">{failureMessage(actions.update.error)}</Alert>
			)}
			{controlFailure !== undefined && (
				<Alert variant="destructive">{failureMessage(controlFailure)}</Alert>
			)}
			{toggleHeldReason && (
				<Text as="p" id={toggleHeldReasonId} size="xs" tone="muted">
					{toggleHeldReason}
				</Text>
			)}
			{!asPage && (
				<Surface variant="card" padding={{ x: 3.5 }} className="flex h-12 items-center gap-2.5">
					<span className="flex-1">
						<RunStatus outcome={automationOutcome(standing)} />
					</span>
					{stateSwitch}
				</Surface>
			)}
			{automation && (
				<>
					{asPage ? (
						<InlineInstructions
							key={automation.instructions}
							instructions={automation.instructions}
							editable={mayManage}
							onSave={(instructions) =>
								actions.update.mutateAsync({
									projectId: projectId,
									automationId: automation.id,
									json: { instructions },
								})
							}
						/>
					) : (
						<Instructions
							instructions={automation.instructions}
							onEdit={mayManage ? () => setDialog({ kind: "instructions" }) : undefined}
						/>
					)}
					{(["routines", "triggers"] as const).map((section) => (
						<TriggersGroup
							key={section}
							section={section}
							triggers={automation.triggers.map((trigger) => ({ key: trigger.id, trigger }))}
							editable={mayManage}
							onOpen={(triggerId) => setDialog({ kind: "trigger", triggerId })}
							onAdd={() => setDialog({ kind: "new_trigger", section })}
						/>
					))}
				</>
			)}
			{!asPage && may.runAutomations && (
				<Button
					variant="secondary"
					disabled={controls.pending}
					onClick={() => void control(() => controls.runAgain())}
				>
					<Play aria-hidden size={12} strokeWidth={2} fill="currentColor" />
					Start a run
				</Button>
			)}
		</>
	);
	const dialogs = automation && (
		<>
			<Dialog open={dialog?.kind === "instructions"} onOpenChange={(opened) => !opened && close()}>
				{dialog?.kind === "instructions" && (
					<InstructionsDialog
						botName={runner?.name ?? "the bot"}
						instructions={automation.instructions}
						onSave={async (instructions) => {
							await actions.update.mutateAsync({
								projectId: projectId,
								automationId: automation.id,
								json: { instructions },
							});
							close();
						}}
					/>
				)}
			</Dialog>
			<Dialog
				open={dialog?.kind === "trigger" || dialog?.kind === "new_trigger"}
				onOpenChange={(opened) => !opened && close()}
			>
				{(dialog?.kind === "trigger" || dialog?.kind === "new_trigger") && (
					<AutomationTriggerDialog
						placed={{ automation, owner }}
						opened={dialog}
						actions={actions}
						done={close}
					/>
				)}
			</Dialog>
			<DeleteAutomationDialog
				name={automation.name}
				open={dialog?.kind === "delete"}
				onOpenChange={(opened) => !opened && close()}
				onDelete={async () => {
					await actions.remove.mutateAsync({ projectId, automationId: automation.id });
					// In the deleted automation's place, so Back doesn't return to it.
					if (asPage) onClose({ replace: true });
					else void navigateToOwnerPage(owner, { page: "automations" }, { replace: true });
				}}
			/>
		</>
	);
	if (page) {
		return (
			<Stage
				label={name}
				navigation={page.navigation}
				icon={null}
				title={title}
				toolbar={
					<>
						<Row gap={2}>
							<Text size="xs" tone="muted">
								{RUN_OUTCOME_LABELS[automationOutcome(standing)]}
							</Text>
							{stateSwitch}
						</Row>
						{may.runAutomations && (
							<StartRunButton
								disabled={controls.pending}
								onClick={() => void control(() => controls.runAgain())}
							/>
						)}
					</>
				}
				bare
				onClose={onClose}
			>
				{/* Scrolling at the stage's edges, with the stage's own room around its parts. */}
				<div className="tab-bar-clearance flex min-h-0 flex-1 flex-col overflow-y-auto">
					<div className="mx-auto flex w-full max-w-3xl flex-col gap-3 p-6 max-md:px-3 max-md:pt-4 max-md:pb-3">
						{settings}
					</div>
				</div>
				{dialogs}
			</Stage>
		);
	}
	return (
		<SidePanel label="Automation" onClose={onClose} headerless className="xl:w-80">
			<div className="tab-bar-clearance flex min-h-0 flex-1 flex-col overflow-y-auto">
				<div className="flex min-h-14 shrink-0 items-center gap-2 pr-3 pl-5 max-md:pl-4">
					{/* Only text is cut short here. The title's controls fit themselves, so their focus rings aren't cropped. */}
					<Heading
						level={2}
						variant="toolbar"
						aria-label={name}
						className={typeof title === "string" ? "min-w-0 flex-1 truncate" : "min-w-0 flex-1"}
					>
						{title}
					</Heading>
				</div>
				<div className="flex flex-col gap-3 px-4 pt-1 pb-6">{settings}</div>
			</div>
			{dialogs}
		</SidePanel>
	);
}

/** Start a run, in the header of the automation's page: round on a phone, as an open file's Present is. */
function StartRunButton({ disabled, onClick }: { disabled: boolean; onClick: () => void }) {
	const desktop = useMediaQuery(SIDE_BY_SIDE);
	if (!desktop)
		return (
			<IconButton label="Start a run" floatsOnPhone disabled={disabled} onClick={onClick}>
				<Play aria-hidden />
			</IconButton>
		);
	return (
		<Button variant="outline" size="sm" disabled={disabled} onClick={onClick}>
			<Play aria-hidden data-icon="inline-start" />
			Start a run
		</Button>
	);
}

/** What the automation tells its bot, with Edit for somebody who may change it. */
function Instructions({
	instructions,
	onEdit,
}: {
	instructions: string;
	onEdit: (() => void) | undefined;
}) {
	const phone = !useMediaQuery(SIDE_BY_SIDE);
	// On a phone, a row as settings' are, its first line cut short, which opens them all to change.
	if (phone && onEdit) {
		return (
			<SettingsGroup label="Instructions">
				<SettingsRow
					label={
						<>
							{/* Named for what it does, as Edit is on a wider screen, rather than read out whole. */}
							<Text className="sr-only">Edit instructions</Text>
							<Text aria-hidden>{instructions}</Text>
						</>
					}
					chevron
					onClick={onEdit}
				/>
			</SettingsGroup>
		);
	}
	return (
		<Surface variant="card">
			<Stack gap={1.5} className="mx-3.5 mt-3 mb-3.5">
				<Row gap={2}>
					<Heading level={4} variant="label" className="flex-1">
						Instructions
					</Heading>
					{onEdit && (
						<Button variant="ghost" size="xs" aria-label="Edit instructions" onClick={onEdit}>
							Edit
							<ChevronRight aria-hidden data-icon="inline-end" />
						</Button>
					)}
				</Row>
				<Text as="div" size="xs" tone="foreground">
					<ExpandableText lines={4}>{instructions}</ExpandableText>
				</Text>
			</Stack>
		</Surface>
	);
}

/**
 * The automation's instructions, written straight into on its own page and
 * saved when you leave the box. A save that fails puts them back. Somebody who
 * may not change them reads them.
 */
function InlineInstructions({
	instructions,
	editable,
	onSave,
}: {
	instructions: string;
	editable: boolean;
	onSave: (instructions: string) => Promise<unknown>;
}) {
	const { fieldProps } = useCommittedDraft(instructions, onSave);
	return <InstructionsCard {...fieldProps} readOnly={!editable} />;
}

/**
 * One of the automation's triggers, or a new one, saved as the dialog closes. A
 * webhook's address and secret save as they change, so its dialog is Done.
 */
function AutomationTriggerDialog({
	placed,
	opened,
	actions,
	done,
}: {
	placed: PlacedAutomation;
	opened: Extract<PanelDialog, { kind: "trigger" | "new_trigger" }>;
	actions: ReturnType<typeof useAutomationActions>;
	done: () => void;
}) {
	const { automation, owner } = placed;
	const addressed = { projectId: automation.projectId, automationId: automation.id };
	const editing =
		opened.kind === "trigger"
			? automation.triggers.find((trigger) => trigger.id === opened.triggerId)
			: undefined;
	return (
		<TriggerDialog
			owner={owner}
			editing={editing && buildTriggerDraft(editing)}
			adding={opened.kind === "new_trigger" ? opened.section : undefined}
			settings={
				editing?.kind === "webhook" ? (
					<>
						{actions.updateTrigger.error && (
							<Alert variant="destructive">{failureMessage(actions.updateTrigger.error)}</Alert>
						)}
						<WebhookGroups
							placed={placed}
							triggerId={editing.id}
							auth={editing.auth}
							filter={editing.filter ?? []}
							onChangeFilter={(filter) =>
								actions.updateTrigger.mutateAsync({
									...addressed,
									triggerId: editing.id,
									json: { kind: "webhook", filter },
								})
							}
							deliveryIdHeader={editing.deliveryIdHeader}
							savingDeliveryId={actions.updateTrigger.isPending}
							onChangeDeliveryIdHeader={(deliveryIdHeader) =>
								actions.updateTrigger.mutateAsync({
									...addressed,
									triggerId: editing.id,
									json: { kind: "webhook", deliveryIdHeader },
								})
							}
							onChangeAuth={(auth) =>
								actions.updateTrigger.mutate({
									...addressed,
									triggerId: editing.id,
									json: { kind: "webhook", auth },
								})
							}
						/>
					</>
				) : undefined
			}
			onSave={(json) =>
				editing
					? actions.updateTrigger.mutateAsync({ ...addressed, triggerId: editing.id, json })
					: actions.addTrigger.mutateAsync({ ...addressed, json })
			}
			onRemove={
				editing
					? () => actions.removeTrigger.mutateAsync({ ...addressed, triggerId: editing.id })
					: undefined
			}
			done={done}
		/>
	);
}

/**
 * A form's submit that waits on `onSave`, keeping the dialog open with why
 * when it fails.
 */
function useSubmit(onSave: () => Promise<unknown>) {
	const { pending, failure, save } = useSaving();
	function submit(event: FormEvent) {
		event.preventDefault();
		void save(onSave);
	}
	return { saving: pending, failure, submit };
}

/** What the automation tells its bot each time it runs, with room to write. */
function InstructionsDialog({
	botName,
	instructions,
	onSave,
}: {
	botName: string;
	instructions: string;
	onSave: (instructions: string) => Promise<unknown>;
}) {
	const [draft, setDraft] = useState(instructions);
	const next = draft.trim();
	const { saving, failure, submit } = useSubmit(() => onSave(next));
	const noteId = useId();
	return (
		<DialogForm width="wide" onSubmit={submit}>
			<DialogFormHeader title="Instructions" />
			<DialogFormBody gap="compact">
				<Text as="p" align="center" size="xs" tone="muted">
					What {botName} does each time this runs.
				</Text>
				{/* Tall enough to write in, as the instructions on the automation's own page are. */}
				<Field className="min-h-64">
					<Textarea
						aria-label="Instructions"
						aria-describedby={noteId}
						value={draft}
						onChange={(event) => setDraft(event.target.value)}
						maxLength={MAX_AUTOMATION_INSTRUCTIONS_CHARACTERS}
						placeholder="e.g. Summarize this week's replies and flag anything that has stalled."
						className="grow"
					/>
					<FieldDescription id={noteId}>{instructionsNote(draft)}</FieldDescription>
				</Field>
				{failure !== undefined && <Alert variant="destructive">{failureMessage(failure)}</Alert>}
			</DialogFormBody>
			<DialogFormFooter
				action={saving ? "Saving…" : "Save"}
				actionDisabled={saving || next === "" || next === instructions}
			/>
		</DialogForm>
	);
}
