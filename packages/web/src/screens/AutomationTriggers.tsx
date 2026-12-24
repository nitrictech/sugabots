import {
	AUTOMATIC_DELIVERY_ID,
	type AutomationTrigger,
	type AutomationTriggerInput,
	type AutomationTriggerUpdate,
	DEFAULT_TIME_ZONE,
	type Routine,
} from "@sugabots/contracts";
import { type ReactNode, useState } from "react";
import type { TriggerKind } from "@/lib/automation-trigger-words.ts";
import { failureMessage } from "@/lib/failure.ts";
import type { ResourceOwner } from "@/lib/resource-owner.tsx";
import {
	defaultSchedule,
	type RoutineReading,
	readingInZone,
	readSchedule,
	scheduleOfReading,
	scheduleReady,
	scheduleSummary,
	triggerLabel,
} from "@/lib/routine-schedule.ts";
import { useSaving } from "@/lib/saving.ts";
import { browserTimeZone } from "@/lib/workspace.ts";
import {
	DialogFormBody,
	DialogFormFooter,
	DialogFormFrame,
	DialogFormHeader,
	DialogFormScroll,
	DialogFormStep,
} from "@/ui/patterns/dialog-form.tsx";
import { SettingsAddRow, SettingsGroup, SettingsRow } from "@/ui/patterns/settings-page.tsx";
import { Alert } from "@/ui/primitives/alert.tsx";
import { Button } from "@/ui/primitives/button.tsx";
import {
	NEW_REPOSITORY_TRIGGER,
	PICK_AN_EVENT_NOTE,
	type RepositoryDraft,
	RepositoryGroups,
	repositoryTrigger,
} from "./AutomationRepository.tsx";
import { TriggerKindMark, TriggerKindStep, triggerKindChoice } from "./AutomationTriggerKinds.tsx";
import {
	NEW_WEBHOOK,
	NewWebhookGroups,
	secretError,
	type WebhookDraft,
} from "./AutomationWebhook.tsx";
import { RoutineGroups } from "./RoutineSchedule.tsx";
import { TimeZoneStep } from "./TimeZoneDialog.tsx";

/*
 * What starts an automation: its routines, then its other triggers, any number
 * of each, each opening a dialog to change it. Add routine sets one up; Add
 * trigger is a dialog that chooses the kind and then sets it up. An automation
 * with none runs only when someone runs it.
 */

/** The page lists an automation's routines apart from its other triggers. */
export type TriggerSection = "routines" | "triggers";

/** The section that lists a trigger of `kind`. */
function chooseTriggerSection(kind: TriggerKind): TriggerSection {
	return kind === "routine" ? "routines" : "triggers";
}

/** Each section's heading, its row while it has none, and its row that adds one. */
const SECTION_WORDS: Record<TriggerSection, { label: string; none: string; add: string }> = {
	routines: { label: "Routines", none: "No routines", add: "Add routine" },
	triggers: { label: "Triggers", none: "No triggers", add: "Add trigger" },
};

/** The note under the empty sections of an automation that nothing starts. */
const RUNS_ONLY_BY_HAND = "It runs only when someone runs it.";

/** A trigger as written in a dialog, before it is saved. */
export type TriggerDraft =
	| {
			kind: "routine";
			reading: RoutineReading;
			timezone: string;
			saved?: { schedule: Routine; timezone: string };
			scheduleChanged?: boolean;
	  }
	| { kind: "webhook"; webhook: WebhookDraft }
	| { kind: "github"; repository: RepositoryDraft };

/** A new trigger of `kind`, as it starts: a daily routine, a webhook taking a bearer token, a repository to pick. */
function newTriggerDraft(kind: TriggerKind): TriggerDraft {
	switch (kind) {
		case "routine": {
			const timezone = browserTimeZone() ?? DEFAULT_TIME_ZONE;
			return {
				kind,
				reading: { kind: "picked", schedule: defaultSchedule(timezone) },
				timezone,
			};
		}
		case "webhook":
			return { kind: "webhook", webhook: NEW_WEBHOOK };
		case "github":
			return { kind: "github", repository: NEW_REPOSITORY_TRIGGER };
	}
}

/** `trigger` as a draft to change. A webhook's secret is changed apart from it, so it starts blank. */
export function buildTriggerDraft(trigger: AutomationTriggerInput): TriggerDraft {
	switch (trigger.kind) {
		case "routine":
			return {
				kind: "routine",
				reading: readSchedule(trigger.schedule, trigger.timezone),
				timezone: trigger.timezone,
				...("id" in trigger && { saved: trigger }),
			};
		case "webhook":
			return {
				kind: "webhook",
				webhook: {
					auth: trigger.auth ?? NEW_WEBHOOK.auth,
					deliveryIdHeader:
						trigger.deliveryIdHeader === undefined
							? AUTOMATIC_DELIVERY_ID
							: trigger.deliveryIdHeader,
					secret: trigger.secret ?? "",
					filter: trigger.filter ?? [],
				},
			};
		case "github":
			return {
				kind: "github",
				repository: {
					repository: { connectorId: trigger.connectorId, repository: trigger.repository },
					events: trigger.events,
				},
			};
	}
}

/** What `draft` saves as, or why it can't be saved yet. */
export function buildTriggerInput(
	draft: TriggerDraft,
): { input: AutomationTriggerInput; changes?: AutomationTriggerUpdate } | { notReady: string } {
	switch (draft.kind) {
		case "routine": {
			if (!scheduleReady(draft.reading)) return { notReady: PICK_A_DAY_NOTE };
			const schedule = scheduleOfReading(draft.reading);
			const { kind, timezone, saved } = draft;
			const input = { kind, schedule, timezone };
			if (!saved) return { input };
			return {
				input,
				changes: {
					kind,
					...(draft.scheduleChanged && { schedule }),
					...(timezone !== saved.timezone && { timezone }),
				},
			};
		}
		case "webhook": {
			const { auth, deliveryIdHeader, secret, filter } = draft.webhook;
			const error = secretError(draft.webhook);
			const supplied = typeof secret === "string" ? secret.trim() : secret;
			if (error) return { notReady: error };
			return {
				input: {
					kind: "webhook",
					auth,
					deliveryIdHeader,
					...(supplied ? { secret: supplied } : {}),
					...(filter.length > 0 ? { filter } : {}),
				},
			};
		}
		case "github": {
			const input = repositoryTrigger(draft.repository);
			if (input) return { input };
			return {
				notReady:
					draft.repository.repository === undefined ? PICK_A_REPOSITORY_NOTE : PICK_AN_EVENT_NOTE,
			};
		}
	}
}

const PICK_A_DAY_NOTE = "Pick at least one day for it to run on.";
const PICK_A_REPOSITORY_NOTE = "Pick the repository it runs on.";

/** One trigger as the list shows it, by a key the list's owner gives it. */
interface ListedTrigger {
	readonly key: string;
	readonly trigger: AutomationTriggerInput | AutomationTrigger;
}

function triggerDetail(trigger: ListedTrigger["trigger"]): string {
	if (trigger.kind === "routine") return trigger.timezone;
	if (
		trigger.kind === "webhook" &&
		("secretStatus" in trigger
			? trigger.secretStatus === "none"
			: typeof trigger.secret === "object")
	)
		return "No authentication";
	return triggerKindChoice(trigger.kind).label;
}

/**
 * An automation's routines, or its other triggers, each opening it to change,
 * then a row adding one, for someone who may change them.
 */
export function TriggersGroup({
	section,
	triggers,
	editable,
	onOpen,
	onAdd,
	headingLevel,
}: {
	section: TriggerSection;
	/** Every trigger of the automation; the group lists those of its section. */
	triggers: readonly ListedTrigger[];
	editable: boolean;
	onOpen: (key: string) => void;
	onAdd: () => void;
	/** Use 3 when the automation opens in a panel beside a chat. */
	headingLevel?: 2 | 3;
}) {
	const words = SECTION_WORDS[section];
	const listed = triggers.filter(({ trigger }) => chooseTriggerSection(trigger.kind) === section);
	return (
		<SettingsGroup label={words.label} headingLevel={headingLevel}>
			{listed.length === 0 && (
				<SettingsRow
					label={words.none}
					sub={section === "triggers" && triggers.length === 0 ? RUNS_ONLY_BY_HAND : undefined}
				/>
			)}
			{listed.map(({ key, trigger }) => {
				const choice = triggerKindChoice(trigger.kind);
				return (
					<SettingsRow
						key={key}
						icon={<TriggerKindMark choice={choice} />}
						label={<span className="whitespace-normal wrap-anywhere">{triggerLabel(trigger)}</span>}
						sub={triggerDetail(trigger)}
						chevron={editable}
						onClick={editable ? () => onOpen(key) : undefined}
					/>
				);
			})}
			{editable && <SettingsAddRow label={words.add} onClick={onAdd} />}
		</SettingsGroup>
	);
}

/**
 * Adding a routine; adding another trigger, a step at a time: its kind, then
 * setting it up; or changing one, straight at the second step, with Remove. `onSave` is given
 * the whole trigger to create and the changes to save on an existing one.
 * The dialog closes once it resolves, and shows why
 * when it fails. `settings` replaces the step's groups for a kind whose
 * existing trigger is changed on its own, such as a webhook's address and
 * secret, which save as they change.
 */
export function TriggerDialog({
	owner,
	editing,
	adding,
	settings,
	savingSettings = false,
	onSave,
	onRemove,
	done,
}: {
	/** The bot or project; its connectors decide which connectors' triggers it may have. */
	owner: ResourceOwner;
	/** The trigger being changed, as a draft; undefined while adding one. */
	editing: TriggerDraft | undefined;
	/** The section a new trigger is added to, while adding one. */
	adding?: TriggerSection;
	settings?: ReactNode;
	savingSettings?: boolean;
	onSave: (
		input: AutomationTriggerInput,
		changes: AutomationTriggerUpdate,
	) => Promise<unknown> | undefined;
	onRemove?: () => Promise<unknown> | undefined;
	done: () => void;
}) {
	const [draft, setDraft] = useState(
		() => editing ?? (adding === "routines" ? newTriggerDraft("routine") : undefined),
	);
	const [choosingZone, setChoosingZone] = useState(false);
	const [filterEditing, setFilterEditing] = useState(false);
	const { pending, failure, save } = useSaving();

	/** Runs `action`, then closes the dialog; a failure keeps it open, saying why. */
	async function settle(action: () => Promise<unknown> | undefined) {
		if (await save(action)) done();
	}

	if (!draft) {
		return (
			<DialogFormFrame>
				<TriggerKindStep
					owner={owner}
					onChoose={(kind) => setDraft(newTriggerDraft(kind))}
					done={done}
				/>
			</DialogFormFrame>
		);
	}
	if (choosingZone && draft.kind === "routine") {
		return (
			<DialogFormFrame>
				<TimeZoneStep
					current={draft.timezone}
					onBack={() => setChoosingZone(false)}
					onChoose={(timezone) => {
						setDraft({
							...draft,
							timezone,
							reading: readingInZone(draft.reading, draft.saved?.schedule, timezone),
						});
						setChoosingZone(false);
					}}
				/>
			</DialogFormFrame>
		);
	}
	const choice = triggerKindChoice(draft.kind);
	const written = buildTriggerInput(draft);
	const saving = settings === undefined;
	return (
		<DialogFormFrame>
			<DialogFormStep
				onSubmit={(event) => {
					event.preventDefault();
					// A confirmation dialog submits its own form through a portal.
					if (event.target !== event.currentTarget) return;
					if (saving && !filterEditing && "input" in written) {
						void settle(() => onSave(written.input, written.changes ?? written.input));
					} else if (!saving && !savingSettings) done();
				}}
			>
				<DialogFormHeader
					title={choice.label}
					onBack={
						editing || adding === "routines"
							? undefined
							: () => {
									setDraft(undefined);
									setFilterEditing(false);
								}
					}
					backDisabled={pending}
				/>
				<DialogFormBody>
					<div inert={pending}>
						<DialogFormScroll height="picker-tall">
							{settings ?? (
								<DraftGroups
									owner={owner}
									draft={draft}
									notReady={"notReady" in written ? written.notReady : undefined}
									onChange={setDraft}
									onFilterEditingChange={setFilterEditing}
									onChooseTimeZone={() => setChoosingZone(true)}
								/>
							)}
						</DialogFormScroll>
					</div>
					{failure !== undefined && <Alert variant="destructive">{failureMessage(failure)}</Alert>}
				</DialogFormBody>
				<DialogFormFooter
					beside={
						onRemove && (
							<Button
								type="button"
								variant="secondary"
								className="mr-auto"
								disabled={pending || savingSettings}
								onClick={() => void settle(onRemove)}
							>
								Remove
							</Button>
						)
					}
					onCancel={saving ? done : undefined}
					cancel={saving}
					cancelDisabled={pending}
					action={
						saving
							? editing
								? "Save"
								: SECTION_WORDS[chooseTriggerSection(draft.kind)].add
							: "Done"
					}
					actionDisabled={
						pending || savingSettings || (saving && (filterEditing || !("input" in written)))
					}
				/>
			</DialogFormStep>
		</DialogFormFrame>
	);
}

/** The groups that set up a draft of its kind, under what it still needs or what it does. */
function DraftGroups({
	owner,
	draft,
	notReady,
	onChange,
	onChooseTimeZone,
	onFilterEditingChange,
}: {
	owner: ResourceOwner;
	draft: TriggerDraft;
	notReady: string | undefined;
	onChange: (draft: TriggerDraft) => void;
	onChooseTimeZone: () => void;
	onFilterEditingChange: (editing: boolean) => void;
}) {
	switch (draft.kind) {
		case "routine":
			return (
				<RoutineGroups
					reading={draft.reading}
					timeZone={draft.timezone}
					onChooseTimeZone={onChooseTimeZone}
					note={
						notReady ??
						(draft.reading.kind === "picked"
							? `Runs ${scheduleSummary(draft.reading.schedule)}.`
							: undefined)
					}
					onChange={(schedule) =>
						onChange({ ...draft, reading: { kind: "picked", schedule }, scheduleChanged: true })
					}
				/>
			);
		case "webhook":
			return (
				<NewWebhookGroups
					draft={draft.webhook}
					onFilterEditingChange={onFilterEditingChange}
					onChange={(webhook) => onChange({ ...draft, webhook })}
				/>
			);
		case "github":
			return (
				<RepositoryGroups
					owner={owner}
					draft={draft.repository}
					onChange={(repository) => onChange({ ...draft, repository })}
				/>
			);
	}
}
