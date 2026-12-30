import {
	AUTOMATIC_DELIVERY_ID,
	type Automation,
	type AutomationTrigger,
	type AutomationTriggerInput,
	MAX_AUTOMATION_INSTRUCTIONS_CHARACTERS,
	MAX_AUTOMATION_NAME_CHARACTERS,
	type NewAutomation,
	type Project,
} from "@sugabots/contracts";
import { type ComponentProps, useId, useState } from "react";
import { useAutomationActions } from "@/lib/automations.ts";
import { characterCount } from "@/lib/character-count.ts";
import { failureMessage } from "@/lib/failure.ts";
import { SIDE_BY_SIDE, useMediaQuery } from "@/lib/media.ts";
import { useProjectBots } from "@/lib/projects.ts";
import {
	automationBotProblem,
	ownerName,
	type ResourceOwner,
	resourceProjectId,
} from "@/lib/resource-owner.tsx";
import {
	SettingsFieldRow,
	SettingsGroup,
	SettingsPage,
	SettingsRow,
	SettingsRowAlert,
	SettingsSelectRow,
} from "@/ui/patterns/settings-page.tsx";
import { Alert } from "@/ui/primitives/alert.tsx";
import { Button } from "@/ui/primitives/button.tsx";
import { Dialog } from "@/ui/primitives/dialog.tsx";
import { Field, FieldDescription, FieldLabel } from "@/ui/primitives/field.tsx";
import { Row } from "@/ui/primitives/layout.tsx";
import { RowValue } from "@/ui/primitives/list-row.tsx";
import { Textarea } from "@/ui/primitives/textarea.tsx";
import { Heading } from "@/ui/primitives/typography.tsx";
import {
	buildTriggerDraft,
	buildTriggerInput,
	TriggerDialog,
	type TriggerDraft,
	type TriggerSection,
	TriggersGroup,
} from "./AutomationTriggers.tsx";
import { useGeneratedSecrets } from "./AutomationWebhook.tsx";

/** An automation with the bot or project it belongs to. */
export interface PlacedAutomation {
	automation: Automation;
	owner: ResourceOwner;
}

/**
 * An automation being made for `owner`. Nothing is saved until Create, which
 * shows any generated secrets before opening the automation.
 */
export function NewAutomationPage({
	headingLevel = 2,
	owner,
	onCancel,
	onCreated,
}: {
	headingLevel?: 2 | 3;
	/** The bot or project it is made for, whose automations it was begun from. */
	owner: ResourceOwner;
	onCancel: () => void;
	onCreated: (automation: Automation) => void;
}) {
	const [name, setName] = useState("");
	const [targetBotId, setTargetBotId] = useState<string | null>(null);
	const [instructions, setInstructions] = useState("");
	const [triggers, setTriggers] = useState<readonly DraftedTrigger[]>([]);
	// The dialog open on a trigger, by its key, or on adding one to a section.
	const [open, setOpen] = useState<{ key: string } | { adding: TriggerSection }>();
	const actions = useAutomationActions();
	const generated = useGeneratedSecrets();
	const listed = triggers.flatMap(({ key, draft }) => {
		const written = buildTriggerInput(draft);
		return "input" in written ? [{ key, trigger: written.input }] : [];
	});
	const ready = name.trim() !== "" && instructions.trim() !== "";
	const editing = open && "key" in open ? triggers.find((one) => one.key === open.key) : undefined;

	async function create() {
		if (!ready) return;
		try {
			const created = await actions.create.mutateAsync({
				projectId: resourceProjectId(owner),
				json: {
					name,
					...(targetBotId && { targetBotId }),
					instructions,
					triggers: listed.map(({ trigger }) => trigger),
				},
			});
			actions.create.reset();
			generated.show(created.secrets, () => onCreated(created.automation));
		} catch {
			// The page shows the error.
		}
	}

	return (
		<SettingsPage
			description={
				"bot" in owner
					? `Something ${owner.bot.name} does without being asked. Set it up, then create it.`
					: "Choose which bot runs this automation and what it should do."
			}
		>
			<SettingsGroup note={automationBotProblem(owner, { targetBotId })}>
				<SettingsFieldRow
					label="Name"
					value={name}
					onChange={setName}
					maxLength={MAX_AUTOMATION_NAME_CHARACTERS}
					placeholder="e.g. Friday pipeline review"
				/>
				<SettingsRow
					label={"bot" in owner ? "Bot" : "Project"}
					trailing={<RowValue>{ownerName(owner)}</RowValue>}
				/>
				{"project" in owner && (
					<AutomationBotRow
						project={owner.project}
						targetBotId={targetBotId}
						disabled={actions.create.isPending}
						onChange={setTargetBotId}
					/>
				)}
			</SettingsGroup>
			<InstructionsField
				headingLevel={headingLevel}
				value={instructions}
				onChange={(event) => setInstructions(event.target.value)}
			/>
			{(["routines", "triggers"] as const).map((section) => (
				<TriggersGroup
					headingLevel={headingLevel}
					key={section}
					section={section}
					triggers={listed}
					editable={!actions.create.isPending}
					onOpen={(key) => setOpen({ key })}
					onAdd={() => setOpen({ adding: section })}
				/>
			))}
			{actions.create.error && (
				<Alert variant="destructive">{failureMessage(actions.create.error)}</Alert>
			)}
			<Row wrap justify="end" gap={2}>
				<Button variant="secondary" onClick={onCancel} disabled={actions.create.isPending}>
					Cancel
				</Button>
				<Button onClick={() => void create()} disabled={!ready || actions.create.isPending}>
					Create automation
				</Button>
			</Row>
			{generated.dialog}
			<Dialog open={open !== undefined} onOpenChange={(opened) => !opened && setOpen(undefined)}>
				{open !== undefined && (
					<TriggerDialog
						owner={owner}
						editing={editing?.draft}
						adding={"adding" in open ? open.adding : undefined}
						onSave={async (input) => {
							const draft = buildTriggerDraft(input);
							setTriggers((current) =>
								editing
									? current.map((one) => (one.key === editing.key ? { ...one, draft } : one))
									: [...current, { key: crypto.randomUUID(), draft }],
							);
						}}
						onRemove={
							editing
								? async () =>
										setTriggers((current) => current.filter((one) => one.key !== editing.key))
								: undefined
						}
						done={() => setOpen(undefined)}
					/>
				)}
			</Dialog>
		</SettingsPage>
	);
}

const PROJECT_DEFAULT = "default";

/** A named bot stays selected even if it leaves the project or the default changes. */
export function AutomationBotRow({
	project,
	targetBotId,
	unavailableBotName,
	disabled,
	onChange,
}: {
	project: Project;
	targetBotId: string | null;
	unavailableBotName?: string;
	disabled: boolean;
	onChange: (targetBotId: string | null) => void;
}) {
	const bots = useProjectBots(project.id);
	const current = bots.data?.find((bot) => bot.id === project.leadBotId);
	const options = [
		{
			value: PROJECT_DEFAULT,
			label: current ? `Use project default (${current.name})` : "Use project default",
		},
		...(bots.data ?? []).map((bot) => ({ value: bot.id, label: bot.name })),
	];
	if (targetBotId && !options.some((option) => option.value === targetBotId)) {
		options.push({
			value: targetBotId,
			label: unavailableBotName
				? `${unavailableBotName} (unavailable)`
				: bots.isPending
					? "Loading bot…"
					: "Bot unavailable",
		});
	}
	return (
		<>
			<SettingsSelectRow
				label="Bot"
				stackOnPhone
				value={targetBotId ?? PROJECT_DEFAULT}
				options={options}
				disabled={disabled || !bots.data}
				onChange={(value) => onChange(value === PROJECT_DEFAULT ? null : value)}
			/>
			{bots.error && <SettingsRowAlert>{failureMessage(bots.error)}</SettingsRowAlert>}
		</>
	);
}

/** A trigger of an automation not made yet, by a key it keeps while it is changed. */
interface DraftedTrigger {
	key: string;
	draft: TriggerDraft;
}

/**
 * A copy of the automation in the same project, paused so the two don't both run.
 * A webhook copy keeps its filter but has its own address and a new secret, so a
 * secret its webhook source made has to be pasted into it again. A repository copy runs on the
 * same repository and events.
 */
export function buildAutomationCopy(
	automation: Automation,
	siblingNames: readonly string[],
): NewAutomation {
	const fields = {
		name: copyName(automation.name, siblingNames),
		...(automation.targetBotId && { targetBotId: automation.targetBotId }),
		instructions: automation.instructions,
		state: "paused" as const,
	};
	return { ...fields, triggers: automation.triggers.map(copiedTrigger) };
}

/** A trigger as a copy of its automation has it: a webhook gets its own address and secret. */
function copiedTrigger(trigger: AutomationTrigger): AutomationTriggerInput {
	switch (trigger.kind) {
		case "routine":
			return { kind: "routine", schedule: trigger.schedule, timezone: trigger.timezone };
		case "webhook":
			return {
				kind: "webhook",
				auth: trigger.auth,
				deliveryIdHeader:
					trigger.deliveryIdHeader === undefined ? AUTOMATIC_DELIVERY_ID : trigger.deliveryIdHeader,
				filter: trigger.filter,
			};
		case "github":
			return {
				kind: "github",
				connectorId: trigger.connectorId,
				repository: trigger.repository,
				events: trigger.events,
			};
	}
}

/**
 * "{name} copy", or "{name} copy 2" and on when that is taken, shortened to
 * fit an automation's name.
 */
function copyName(name: string, taken: readonly string[]): string {
	for (let number = 1; ; number++) {
		const suffix = number === 1 ? " copy" : ` copy ${number}`;
		const candidate = `${name.slice(0, MAX_AUTOMATION_NAME_CHARACTERS - suffix.length)}${suffix}`;
		if (!taken.includes(candidate)) return candidate;
	}
}

/** The page supplies a section level. In a dialog the dialog title already names the field. */
export function InstructionsField({
	value,
	headingLevel,
	...field
}: {
	value: string;
	headingLevel?: 2 | 3;
} & Pick<
	ComponentProps<"textarea">,
	"onChange" | "onBlur" | "onKeyDown" | "readOnly" | "disabled"
>) {
	const id = useId();
	const descriptionId = useId();
	const wide = useMediaQuery(SIDE_BY_SIDE);
	return (
		<Field>
			{headingLevel && (
				<Heading level={headingLevel} variant="section">
					Instructions
				</Heading>
			)}
			<FieldLabel htmlFor={id} className="sr-only">
				Instructions
			</FieldLabel>
			<Textarea
				id={id}
				aria-describedby={field.readOnly ? undefined : descriptionId}
				value={value}
				maxLength={MAX_AUTOMATION_INSTRUCTIONS_CHARACTERS}
				placeholder="What it should do each time it runs."
				rows={wide ? 8 : 5}
				className="field-sizing-fixed"
				{...field}
			/>
			{!field.readOnly && (
				<FieldDescription id={descriptionId}>
					Say what to look at, what to do, and what a good result looks like.{" "}
					{characterCount(value.length, MAX_AUTOMATION_INSTRUCTIONS_CHARACTERS)}.
				</FieldDescription>
			)}
		</Field>
	);
}
