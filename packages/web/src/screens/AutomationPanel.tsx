import { ChevronDown, ChevronRight, ChevronUp, Play, Sliders } from "@nitric/suga-icons";
import type { Automation, ChatDetails } from "@sugabots/contracts";
import { cn } from "cn";
import { useId, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useAutomationActions, useAutomations } from "@/lib/automations.ts";
import { useAutomationControls } from "@/lib/chats.ts";
import { failureMessage } from "@/lib/failure.ts";
import { SIDE_BY_SIDE, useMediaQuery } from "@/lib/media.ts";
import {
	automationBotProblem,
	ownerName,
	type ResourceOwner,
	resourcePermissions,
	resourceProjectId,
	useNavigateToOwnerPage,
} from "@/lib/resource-owner.tsx";
import { useSaving } from "@/lib/saving.ts";
import { OwnerPageCrumb, PhoneOwner } from "@/shell/BotCrumb.tsx";
import { type RenderStageHeading, Stage } from "@/shell/Stage.tsx";
import {
	DialogForm,
	DialogFormBody,
	DialogFormFooter,
	DialogFormHeader,
} from "@/ui/patterns/dialog-form.tsx";
import { SettingsGroup } from "@/ui/patterns/settings-page.tsx";
import { Alert } from "@/ui/primitives/alert.tsx";
import { Button } from "@/ui/primitives/button.tsx";
import { Dialog, DialogTrigger } from "@/ui/primitives/dialog.tsx";
import { ListRow } from "@/ui/primitives/list-row.tsx";
import { OverflowFade } from "@/ui/primitives/overflow-fade.tsx";
import { Surface } from "@/ui/primitives/surface.tsx";
import { Switch } from "@/ui/primitives/switch.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/primitives/tooltip.tsx";
import { Heading, Text } from "@/ui/primitives/typography.tsx";
import { useCommittedDraft } from "@/ui/primitives/use-committed-draft.ts";
import { AutomationTitle, DeleteAutomationDialog, DuplicateItem } from "./AutomationActions.tsx";
import {
	AutomationBotRow,
	buildAutomationCopy,
	InstructionsField,
	type PlacedAutomation,
} from "./AutomationEditor.tsx";
import { automationOutcome, RunStatus } from "./AutomationRun.tsx";
import {
	buildTriggerDraft,
	TriggerDialog,
	type TriggerSection,
	TriggersGroup,
} from "./AutomationTriggers.tsx";
import { useGeneratedSecrets, WebhookGroups } from "./AutomationWebhook.tsx";
import { ProjectAccessDialog } from "./DirectChatAccess.tsx";
import { SidePanel } from "./SidePanel.tsx";

/** What the panel reads of how the automation stands. */
type PanelStanding = Pick<
	NonNullable<ChatDetails["automation"]>,
	"id" | "projectId" | "state" | "pausedAfterFailures"
>;

/** What the panel has open over the page, if anything. */
type PanelDialog =
	| { kind: "delete" }
	| { kind: "instructions" }
	/** A trigger, by its id. */
	| { kind: "trigger"; triggerId: string }
	/** A new routine, or another new trigger. */
	| { kind: "new_trigger"; section: TriggerSection };

/**
 * An automation beside its feed, set up in place: whether it is on, what it
 * is told, what starts it, and where its results go, then Start a run.
 * Managers can rename it from its title or the menu, which also offers
 * Duplicate and Delete. Other members see the title as plain text.
 *
 * On its own page the full name heads the settings. The name beside the
 * breadcrumb stays available for renaming while the settings scroll.
 */
export function AutomationPanel({
	owner,
	chatId,
	standing,
	asPage = false,
	onClose,
}: {
	/** The bot or project whose automation it is. */
	owner: ResourceOwner;
	/** Its feed, refreshed when it changes; undefined where it is shown without one. */
	chatId: string | undefined;
	/** How the automation stands, as its feed knows it. */
	standing: PanelStanding;
	asPage?: boolean;
	/** Returns to the list on the standalone page or closes the panel beside the feed. */
	onClose: () => void;
}) {
	const projectId = resourceProjectId(owner);
	const may = resourcePermissions(owner);
	const { data: automations, isPending, error } = useAutomations(projectId);
	const automation = automations?.find((one) => one.id === standing.id);
	const problem = automation && automationBotProblem(owner, automation);
	const controls = useAutomationControls(chatId, standing);
	const actions = useAutomationActions();
	const generated = useGeneratedSecrets();
	const navigateToOwnerPage = useNavigateToOwnerPage();
	const [dialog, setDialog] = useState<PanelDialog>();
	// Pausing and Start a run go through the feed's own controls, so why they failed is kept here.
	const [controlFailure, setControlFailure] = useState<unknown>();
	const mayManage = may.manageAutomations;
	const savingInstructions = useRef<Promise<unknown> | undefined>(undefined);
	const [waitingForSave, setWaitingForSave] = useState(false);
	const pending = controls.pending || waitingForSave;
	const active = standing.state === "enabled";
	const mayToggle = !!automation && mayManage && (active || !problem);
	const close = () => {
		actions.rotateSecret.reset();
		setDialog(undefined);
	};

	async function control(work: () => Promise<unknown>) {
		setControlFailure(undefined);
		// Clicking Start a run blurs the editor first. Keep that click and run only after the save.
		if (savingInstructions.current) {
			setWaitingForSave(true);
			try {
				await savingInstructions.current;
			} catch {
				// The instructions already show the failure.
				return;
			} finally {
				setWaitingForSave(false);
			}
		}
		try {
			await work();
		} catch (error) {
			setControlFailure(error);
		}
	}

	function saveInstructions(instructions: string) {
		const request = actions.update.mutateAsync({
			projectId,
			automationId: standing.id,
			json: { instructions },
		});
		savingInstructions.current = request;
		return request.finally(() => {
			savingInstructions.current = undefined;
		});
	}

	const title = automation?.name ?? "Automation";
	const phone = !useMediaQuery(SIDE_BY_SIDE);
	const run = () => void control(() => controls.runAgain());
	const runPlacement = startRunPlacement();
	function startRunPlacement() {
		if (!automation || !may.runAutomations || problem) return;
		if (!asPage) return "inline";
		if (!phone) return "header";
		return mayManage && automation ? "menu" : "inline";
	}

	async function duplicate(original: Automation) {
		const created = await actions.create.mutateAsync({
			projectId,
			json: buildAutomationCopy(original, automations?.map(({ name }) => name) ?? []),
		});
		actions.create.reset();
		generated.show(
			created.secrets,
			() =>
				void navigateToOwnerPage(owner, {
					page: "automation",
					automationId: created.automation.id,
				}),
		);
	}

	const renderName: RenderStageHeading = (control) => {
		const content = control ?? <span title={title}>{title}</span>;
		const className = cn("min-w-0", !control && "truncate");
		return asPage ? (
			<Text size="sm" weight="semibold" className={className}>
				{content}
			</Text>
		) : (
			<Heading level={2} variant="toolbar" aria-label={title} className={className}>
				{content}
			</Heading>
		);
	};
	const headerTitle =
		mayManage && automation ? (
			<AutomationTitle
				key={automation.id}
				renderHeading={renderName}
				subtitle={asPage && phone ? ownerName(owner) : undefined}
				name={automation.name}
				run={runPlacement === "menu" ? { start: run, pending } : undefined}
				onRename={controls.rename}
				onDelete={() => setDialog({ kind: "delete" })}
			>
				{!automation.unavailableBotName && (
					<DuplicateItem
						duplicating={actions.create.isPending || actions.update.isPending || pending}
						onDuplicate={() => void control(() => duplicate(automation))}
					/>
				)}
			</AutomationTitle>
		) : asPage && phone ? (
			<PhoneOwner owner={owner} />
		) : (
			renderName()
		);

	const notice =
		problem ?? (!mayManage && "Only someone who may change this automation can turn it on or off.");
	const noticeId = useId();
	const stateSwitch = (
		<Tooltip disabled={!mayToggle}>
			<TooltipTrigger
				render={
					// On a wrapper, because a disabled switch receives no pointer events.
					<span className="inline-flex shrink-0">
						<Switch
							aria-label="Automation on"
							aria-describedby={notice ? noticeId : undefined}
							checked={active}
							disabled={!mayToggle || pending}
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

	const settings = (
		<>
			<div className="max-md:mb-(--tab-bar-space) flex min-h-0 flex-1 flex-col overflow-y-auto md:scroll-gutter-centered">
				<div
					className={cn(
						"flex flex-col gap-3 px-4 pt-1 pb-6",
						asPage && "mx-auto w-full max-w-3xl gap-6 pt-6",
					)}
				>
					{asPage && (
						<Heading level={1} variant="page" className="wrap-anywhere">
							{title}
						</Heading>
					)}
					{asPage && actions.update.error && (
						<Alert variant="destructive">{failureMessage(actions.update.error)}</Alert>
					)}
					{controlFailure !== undefined && (
						<Alert variant="destructive">{failureMessage(controlFailure)}</Alert>
					)}
					{notice && (
						<Text as="p" id={noticeId} tone={problem ? "destructive" : "muted"} size="xs">
							{notice}
						</Text>
					)}
					<Surface variant="card" padding={{ x: 3.5 }} className="flex h-12 items-center gap-2.5">
						<span className="flex-1">
							<RunStatus outcome={automationOutcome(standing)} />
						</span>
						{stateSwitch}
					</Surface>
					{!automation && isPending && (
						<Text role="status" size="sm" tone="muted">
							Loading automation…
						</Text>
					)}
					{!automation && !isPending && (
						<Alert variant="destructive">
							{error ? failureMessage(error) : "Automation not found"}
						</Alert>
					)}
					{automation && (
						<>
							{"project" in owner && (
								<SettingsGroup>
									<AutomationBotRow
										project={owner.project}
										targetBotId={automation.targetBotId}
										unavailableBotName={automation.unavailableBotName}
										disabled={!mayManage || pending}
										onChange={(id) => void control(() => controls.setTargetBot(id))}
									/>
								</SettingsGroup>
							)}
							{asPage ? (
								<InlineInstructions
									instructions={automation.instructions}
									editable={mayManage}
									saving={actions.update.isPending}
									onSave={saveInstructions}
								/>
							) : (
								<Dialog
									open={dialog?.kind === "instructions"}
									onOpenChange={(open) => {
										if (!actions.update.isPending)
											setDialog(open ? { kind: "instructions" } : undefined);
									}}
								>
									<InstructionsPreview
										instructions={automation.instructions}
										editable={mayManage}
									/>
									{dialog?.kind === "instructions" && (
										<InstructionsDialog
											instructions={automation.instructions}
											onSave={async (instructions) => {
												await saveInstructions(instructions);
												close();
											}}
										/>
									)}
								</Dialog>
							)}
							{"bot" in owner && mayManage && (
								<ProjectAccessDialog bot={owner.bot} automation={automation}>
									<DialogTrigger render={<Button size="sm" variant="outline" />}>
										<Sliders aria-hidden />
										Access to your projects
									</DialogTrigger>
								</ProjectAccessDialog>
							)}
							{(["routines", "triggers"] as const).map((section) => (
								<TriggersGroup
									headingLevel={asPage ? 2 : 3}
									key={section}
									section={section}
									triggers={automation.triggers.map((trigger) => ({ key: trigger.id, trigger }))}
									editable={mayManage && !actions.create.isPending}
									onOpen={(triggerId) => setDialog({ kind: "trigger", triggerId })}
									onAdd={() => setDialog({ kind: "new_trigger", section })}
								/>
							))}
						</>
					)}
					{runPlacement === "inline" && (
						<Button variant="secondary" disabled={pending} onClick={run}>
							<Play aria-hidden fill="currentColor" />
							Start a run
						</Button>
					)}
				</div>
			</div>
			{generated.dialog}
			{automation && (
				<DeleteAutomationDialog
					name={automation.name}
					open={dialog?.kind === "delete"}
					onOpenChange={(opened) => !opened && close()}
					onDelete={async () => {
						await actions.remove.mutateAsync({ projectId, automationId: automation.id });
						if (asPage) onClose();
						else void navigateToOwnerPage(owner, { page: "automations" }, { replace: true });
					}}
				/>
			)}
			{automation && (
				<Dialog
					open={dialog?.kind === "trigger" || dialog?.kind === "new_trigger"}
					onOpenChange={(opened) => {
						if (
							!opened &&
							!actions.rotateSecret.isPending &&
							!actions.addTrigger.isPending &&
							!actions.updateTrigger.isPending &&
							!actions.removeTrigger.isPending
						)
							close();
					}}
				>
					{(dialog?.kind === "trigger" || dialog?.kind === "new_trigger") && (
						<AutomationTriggerDialog
							placed={{ automation, owner }}
							opened={dialog}
							actions={actions}
							showSecrets={generated.show}
							done={close}
						/>
					)}
				</Dialog>
			)}
		</>
	);

	if (asPage) {
		return (
			<Stage
				label={title}
				navigation={<OwnerPageCrumb owner={owner} page="automations" />}
				icon={null}
				title={title}
				renderTitle={() => headerTitle}
				bare
				toolbar={
					runPlacement === "header" && (
						<Button
							variant="secondary"
							size="sm"
							className="ml-auto"
							disabled={pending}
							onClick={run}
						>
							<Play aria-hidden fill="currentColor" />
							Start a run
						</Button>
					)
				}
				onClose={onClose}
			>
				{settings}
			</Stage>
		);
	}
	return (
		<SidePanel
			label="Automation"
			onClose={onClose}
			headerless
			className="xl:w-80"
			actions={phone && headerTitle}
		>
			{!phone && (
				<header className="flex min-h-14 shrink-0 items-center pr-3 pl-5">{headerTitle}</header>
			)}
			{settings}
		</SidePanel>
	);
}

/** One action opens the complete instructions for editing. Readers can unfold long text in place. */
function InstructionsPreview({
	instructions,
	editable,
}: {
	instructions: string;
	editable: boolean;
}) {
	const id = useId();
	const [overflowing, setOverflowing] = useState(false);
	const [expanded, setExpanded] = useState(false);
	const preview = (
		<Text
			id={id}
			size="sm"
			leading="normal"
			className="min-w-0 flex-1 whitespace-pre-wrap wrap-anywhere"
		>
			<OverflowFade
				as="span"
				lines={4}
				expanded={!editable && expanded}
				onOverflowChange={editable ? undefined : setOverflowing}
			>
				{instructions}
			</OverflowFade>
		</Text>
	);
	return (
		<SettingsGroup headingLevel={3} label="Instructions">
			{editable ? (
				<ListRow render={<DialogTrigger aria-label="Edit instructions" />}>
					{preview}
					<Text tone="muted" className="shrink-0">
						<ChevronRight aria-hidden />
					</Text>
				</ListRow>
			) : (
				<ListRow className="flex-col items-stretch gap-1">
					{preview}
					{overflowing && (
						<Button
							variant="ghost"
							size="sm"
							className="self-start"
							aria-controls={id}
							aria-expanded={expanded}
							onClick={({ currentTarget }) => {
								if (!expanded) return setExpanded(true);
								// The button can move above the viewport when a long preview collapses.
								flushSync(() => setExpanded(false));
								currentTarget.scrollIntoView({ block: "nearest" });
							}}
						>
							{expanded ? "Show less" : "Show more"}
							{expanded ? <ChevronUp aria-hidden /> : <ChevronDown aria-hidden />}
						</Button>
					)}
				</ListRow>
			)}
		</SettingsGroup>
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
	saving,
	onSave,
}: {
	instructions: string;
	editable: boolean;
	saving: boolean;
	onSave: (instructions: string) => Promise<unknown>;
}) {
	const { fieldProps } = useCommittedDraft(instructions, onSave);
	return (
		<InstructionsField headingLevel={2} {...fieldProps} readOnly={!editable} disabled={saving} />
	);
}

/**
 * One of the automation's triggers, or a new one, saved as the dialog closes. A
 * webhook's address and secret save as they change, so its dialog is Done.
 */
function AutomationTriggerDialog({
	placed,
	opened,
	showSecrets,
	actions,
	done,
}: {
	placed: PlacedAutomation;
	opened: Extract<PanelDialog, { kind: "trigger" | "new_trigger" }>;
	actions: ReturnType<typeof useAutomationActions>;
	showSecrets: ReturnType<typeof useGeneratedSecrets>["show"];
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
			savingSettings={actions.updateTrigger.isPending || actions.rotateSecret.isPending}
			settings={
				editing?.kind === "webhook" ? (
					<>
						{actions.updateTrigger.error && (
							<Alert variant="destructive">{failureMessage(actions.updateTrigger.error)}</Alert>
						)}
						<WebhookGroups
							placed={placed}
							triggerId={editing.id}
							secretStatus={editing.secretStatus}
							rotateSecret={actions.rotateSecret}
							showSecrets={showSecrets}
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
			onSave={(json, changes) =>
				editing
					? actions.updateTrigger.mutateAsync({
							...addressed,
							triggerId: editing.id,
							json: changes,
						})
					: actions.addTrigger.mutateAsync({ ...addressed, json }).then((result) => {
							actions.addTrigger.reset();
							showSecrets(result.secrets);
						})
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

/** The dialog saves explicitly so Cancel always leaves the original instructions in place. */
function InstructionsDialog({
	instructions,
	onSave,
}: {
	instructions: string;
	onSave: (instructions: string) => Promise<unknown>;
}) {
	const [draft, setDraft] = useState(instructions);
	const next = draft.trim();
	const { pending, failure, save } = useSaving();
	const changed = next !== "" && next !== instructions;
	return (
		<DialogForm
			width="wide"
			onSubmit={(event) => {
				event.preventDefault();
				if (changed) void save(() => onSave(next));
			}}
		>
			<DialogFormHeader title="Instructions" />
			<DialogFormBody gap="compact">
				<Text as="p" align="center" size="xs" tone="muted">
					What the bot does each time this runs.
				</Text>
				<InstructionsField
					value={draft}
					onChange={(event) => setDraft(event.target.value)}
					disabled={pending}
				/>
				{failure !== undefined && <Alert variant="destructive">{failureMessage(failure)}</Alert>}
			</DialogFormBody>
			<DialogFormFooter
				action={pending ? "Saving…" : "Save"}
				actionDisabled={pending || !changed}
				cancelDisabled={pending}
			/>
		</DialogForm>
	);
}
