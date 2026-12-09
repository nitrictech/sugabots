import { type ChatDetails, MAX_AUTOMATION_INSTRUCTIONS_CHARACTERS } from "@sugabots/contracts";
import { cn } from "cn";
import { ChevronRight, Play } from "lucide-react";
import { type FormEvent, useId, useState } from "react";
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
import { OwnerPageCrumb } from "@/shell/BotCrumb.tsx";
import { PageHeader } from "@/shell/Page.tsx";
import { Tip } from "@/ui/patterns/tip.tsx";
import { Alert } from "@/ui/primitives/alert.tsx";
import { Button } from "@/ui/primitives/button.tsx";
import { Field, FieldDescription } from "@/ui/primitives/field.tsx";
import { Stack } from "@/ui/primitives/layout.tsx";
import {
	ResponsiveDialog,
	ResponsiveDialogBody,
	ResponsiveDialogContent,
	ResponsiveDialogFooter,
	ResponsiveDialogForm,
	ResponsiveDialogHeader,
} from "@/ui/primitives/responsive-dialog.tsx";
import { Surface } from "@/ui/primitives/surface.tsx";
import { Switch } from "@/ui/primitives/switch.tsx";
import { Textarea } from "@/ui/primitives/textarea.tsx";
import { useCommittedDraft } from "@/ui/primitives/use-committed-draft.ts";
import { InstructionsCard, instructionsNote, type PlacedAutomation } from "./AutomationEditor.tsx";
import { AutomationMoreMenu } from "./AutomationMoreMenu.tsx";
import { automationOutcome, RUN_OUTCOME_LABELS, RunStatus } from "./AutomationRun.tsx";
import {
	buildTriggerDraft,
	TriggerDialog,
	type TriggerSection,
	TriggersGroup,
} from "./AutomationTriggers.tsx";
import { WebhookGroups } from "./AutomationWebhook.tsx";
import { ShowMore, SidePanel } from "./SidePanel.tsx";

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
	| { kind: "new_trigger"; section: TriggerSection };

/**
 * An automation beside its feed, set up in place: whether it is on, what it
 * is told, what starts it, and where its results go, then Start a run. Its ⋯
 * renames, duplicates or deletes it. Somebody who may not manage its bot's or
 * project's automations sees it without being able to change it.
 *
 * Without `onClose` it is the automation's own page rather than beside its
 * feed: under its breadcrumb, with whether it runs, Start a run and its ⋯ at the
 * top, and its instructions written straight into.
 */
export function AutomationPanel({
	owner,
	chatId,
	standing,
	onClose,
}: {
	/** The bot or project whose automation it is. */
	owner: ResourceOwner;
	/** Its feed, refreshed when it changes; undefined where it is shown without one. */
	chatId: string | undefined;
	/** How the automation stands, as its feed knows it. */
	standing: PanelStanding;
	/** Closes it beside the feed; undefined where it is the page. */
	onClose: (() => void) | undefined;
}) {
	const projectId = resourceProjectId(owner);
	const may = resourcePermissions(owner);
	// The bot that runs it, which its instructions are written to.
	const runner = useLeadBot(owner);
	const automation = useAutomations(projectId).data?.find((one) => one.id === standing.id);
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

	const more = mayManage && automation && (
		<AutomationMoreMenu
			owner={owner}
			automation={automation}
			chatId={chatId}
			onDeleted={() => void navigateToOwnerPage(owner, { page: "automations" }, { replace: true })}
			onFailure={setControlFailure}
		/>
	);

	// Why the switch is held, shown in the panel and read with the switch.
	const toggleHeldReason = mayToggle
		? undefined
		: may.pauseAutomations
			? "Only someone who may change this automation can turn it back on."
			: "Only someone who may change this automation can turn it on or off.";
	const toggleHeldReasonId = useId();
	const stateSwitch = (
		<Tip label={active ? "Pause automation" : "Resume automation"} side="top" disabled={!mayToggle}>
			{/* On a wrapper, because a disabled switch receives no pointer events. */}
			<span className="inline-flex shrink-0">
				<Switch
					aria-label="Automation on"
					aria-describedby={toggleHeldReason && toggleHeldReasonId}
					checked={active}
					disabled={!mayToggle || controls.pending}
					onCheckedChange={(on) => void control(() => controls.setPaused(!on))}
				/>
			</span>
		</Tip>
	);

	// On a phone, across from Back at the top, as a phone's page has its actions; else beside the name.
	const phone = !useMediaQuery(SIDE_BY_SIDE);

	const asPage = onClose === undefined;
	const moreInBar = phone && !asPage;
	const settings = (
		<>
			<div className="tab-bar-clearance flex min-h-0 flex-1 flex-col overflow-y-auto">
				{!asPage && (
					<div className="flex h-14 shrink-0 items-center gap-2 pr-3 pl-5 max-md:pl-4">
						<h3 className="m-0 min-w-0 flex-1 truncate font-semibold text-sm text-foreground">
							{automation?.name ?? "Automation"}
						</h3>
						{!moreInBar && more}
					</div>
				)}
				<div
					className={cn(
						"flex flex-col gap-3 px-4 pt-1 pb-6",
						asPage && "mx-auto w-full max-w-3xl pt-6",
					)}
				>
					{actions.update.error && (
						<Alert variant="destructive">{failureMessage(actions.update.error)}</Alert>
					)}
					{controlFailure !== undefined && (
						<Alert variant="destructive">{failureMessage(controlFailure)}</Alert>
					)}
					{toggleHeldReason && (
						<p id={toggleHeldReasonId} className="m-0 text-muted-foreground text-xs">
							{toggleHeldReason}
						</p>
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
									headingLevel={asPage ? 2 : 3}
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
				</div>
			</div>
			{automation && (
				<>
					<ResponsiveDialog
						open={dialog?.kind === "instructions"}
						onOpenChange={(opened) => !opened && close()}
					>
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
					</ResponsiveDialog>
					<ResponsiveDialog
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
					</ResponsiveDialog>
				</>
			)}
		</>
	);
	if (asPage) {
		return (
			<section aria-label="Automation" className="flex min-h-0 min-w-0 flex-1 flex-col">
				<PageHeader
					title={automation?.name ?? "Automation"}
					parent={<OwnerPageCrumb owner={owner} page="automations" />}
					place={{ kind: "owner", owner }}
					actions={
						<span className="flex shrink-0 items-center gap-2">
							{/* Whether it runs, and running it now, at the top as a page's own actions. */}
							<span className="flex items-center gap-2 text-muted-foreground text-xs">
								<span className="max-md:sr-only">
									{RUN_OUTCOME_LABELS[automationOutcome(standing)]}
								</span>
								{stateSwitch}
							</span>
							{may.runAutomations && (
								<Button
									variant="secondary"
									size="sm"
									disabled={controls.pending}
									onClick={() => void control(() => controls.runAgain())}
								>
									<Play aria-hidden size={12} strokeWidth={2} fill="currentColor" />
									Start a run
								</Button>
							)}
							{more}
						</span>
					}
				/>
				{settings}
			</section>
		);
	}
	return (
		<SidePanel
			label="Automation"
			onClose={onClose}
			headerless
			className="xl:w-80"
			actions={moreInBar && more}
		>
			{settings}
		</SidePanel>
	);
}

/** Instructions longer than this are folded to four lines until asked for the rest. */
const INSTRUCTIONS_FOLDED_OVER = 200;

/** What the automation tells its bot, with Edit for somebody who may change it. */
function Instructions({
	instructions,
	onEdit,
}: {
	instructions: string;
	onEdit: (() => void) | undefined;
}) {
	const [open, setOpen] = useState(false);
	const phone = !useMediaQuery(SIDE_BY_SIDE);
	const folds = instructions.length > INSTRUCTIONS_FOLDED_OVER;
	// On a phone, a row as settings' are, its first line cut short, which opens them all to change.
	if (phone && onEdit) {
		return (
			<button
				type="button"
				aria-label="Edit instructions"
				onClick={onEdit}
				className="focus-ring flex w-full items-center gap-2 rounded-xl border border-border bg-card px-3.5 py-3 text-left active:bg-accent"
			>
				<span className="flex min-w-0 flex-1 flex-col gap-0.5">
					<span className="text-xs text-muted-foreground">Instructions</span>
					<span className="truncate text-sm text-foreground">{instructions}</span>
				</span>
				<ChevronRight
					aria-hidden
					size={16}
					strokeWidth={2}
					className="shrink-0 text-muted-foreground"
				/>
			</button>
		);
	}
	return (
		<Surface variant="card">
			<Stack gap={1.5} className="mx-3.5 mt-3 mb-3.5">
				<div className="flex items-center gap-2">
					<h4 className="m-0 flex-1 font-normal text-xs text-muted-foreground">Instructions</h4>
					{onEdit && (
						<Button
							variant="ghost"
							size="xs"
							aria-label="Edit instructions"
							onClick={onEdit}
							className="gap-0.5 text-muted-foreground"
						>
							Edit
							<ChevronRight aria-hidden size={13} strokeWidth={2.2} />
						</Button>
					)}
				</div>
				<p
					className={cn(
						"m-0 whitespace-pre-wrap text-xs text-foreground leading-normal",
						folds && !open && "line-clamp-4",
					)}
				>
					{instructions}
				</p>
				{folds && <ShowMore open={open} onToggle={() => setOpen(!open)} />}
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
	return (
		<ResponsiveDialogContent width="wide">
			<ResponsiveDialogHeader
				title="Instructions"
				description={<>What {botName} does each time this runs.</>}
			/>
			<ResponsiveDialogForm onSubmit={submit}>
				<ResponsiveDialogBody>
					<Field>
						<Textarea
							aria-label="Instructions"
							value={draft}
							onChange={(event) => setDraft(event.target.value)}
							maxLength={MAX_AUTOMATION_INSTRUCTIONS_CHARACTERS}
							placeholder="e.g. Summarize this week's replies and flag anything that has stalled."
							className="min-h-60"
						/>
						<FieldDescription>{instructionsNote(draft)}</FieldDescription>
					</Field>
					{failure !== undefined && <Alert variant="destructive">{failureMessage(failure)}</Alert>}
				</ResponsiveDialogBody>
				<ResponsiveDialogFooter busy={saving}>
					<Button type="submit" disabled={saving || next === "" || next === instructions}>
						{saving ? "Saving…" : "Save"}
					</Button>
				</ResponsiveDialogFooter>
			</ResponsiveDialogForm>
		</ResponsiveDialogContent>
	);
}
