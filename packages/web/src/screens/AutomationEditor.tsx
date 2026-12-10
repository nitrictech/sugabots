import {
	AUTOMATIC_DELIVERY_ID,
	type Automation,
	type AutomationTrigger,
	type AutomationTriggerInput,
	MAX_AUTOMATION_INSTRUCTIONS_CHARACTERS,
	MAX_AUTOMATION_NAME_CHARACTERS,
	type NewAutomation,
} from "@sugabots/contracts";
import { type ComponentProps, useId, useState } from "react";
import { useAutomationActions } from "@/lib/automations.ts";
import { characterCount } from "@/lib/character-count.ts";
import { failureMessage } from "@/lib/failure.ts";
import {
	ownerName,
	type ResourceOwner,
	resourceProjectId,
	useLeadBot,
} from "@/lib/resource-owner.tsx";
import { Alert } from "@/ui/alert.tsx";
import { Button } from "@/ui/button.tsx";
import { DeleteDialog } from "@/ui/delete-dialog.tsx";
import { Dialog } from "@/ui/dialog.tsx";
import {
	SettingsFieldRow,
	SettingsGroup,
	SettingsPage,
	SettingsRow,
	SettingsValue,
} from "@/ui/settings-page.tsx";
import { Textarea } from "@/ui/textarea.tsx";
import { AskPersonalAssistant } from "./AskPersonalAssistant.tsx";
import {
	buildTriggerDraft,
	buildTriggerInput,
	TriggerDialog,
	type TriggerDraft,
	type TriggerSection,
	TriggersGroup,
} from "./AutomationTriggers.tsx";

/** An automation with the bot or project it belongs to. */
export interface PlacedAutomation {
	automation: Automation;
	owner: ResourceOwner;
}

/**
 * An automation being made for `owner`. Nothing is saved until Create, which
 * opens the new automation's own page; a webhook's secret is made then, and
 * shown there.
 */
export function NewAutomationPage({
	owner,
	onCancel,
	onCreated,
}: {
	/** The bot or project it is made for, whose automations it was begun from. */
	owner: ResourceOwner;
	onCancel: () => void;
	onCreated: (automation: Automation) => void;
}) {
	const [name, setName] = useState("");
	const [instructions, setInstructions] = useState("");
	const [triggers, setTriggers] = useState<readonly DraftedTrigger[]>([]);
	// The dialog open on a trigger, by its key, or on adding one to a section.
	const [open, setOpen] = useState<{ key: string } | { adding: TriggerSection }>();
	const actions = useAutomationActions();
	const runner = useLeadBot(owner);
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
					instructions,
					triggers: listed.map(({ trigger }) => trigger),
				},
			});
			onCreated(created.automation);
		} catch {
			// The page shows the error.
		}
	}

	return (
		<SettingsPage
			title={name.trim() || "New automation"}
			description={
				runner
					? `Something ${runner.name} does without being asked. Set it up, then create it.`
					: "Set it up, then create it."
			}
		>
			<AskPersonalAssistant
				prompt={`Help me set up an automation ${"bot" in owner ? `for ${owner.bot.name}` : `in the ${owner.project.name} project`}. Ask me what it should do, how often it should run, and when, then create it.`}
			/>
			<SettingsGroup>
				<SettingsFieldRow
					label="Name"
					value={name}
					onChange={setName}
					maxLength={MAX_AUTOMATION_NAME_CHARACTERS}
					placeholder="e.g. Friday pipeline review"
				/>
				<SettingsRow
					label={"bot" in owner ? "Bot" : "Project"}
					trailing={<SettingsValue>{ownerName(owner)}</SettingsValue>}
				/>
			</SettingsGroup>
			<InstructionsCard
				value={instructions}
				onChange={(event) => setInstructions(event.target.value)}
			/>
			{(["routines", "triggers"] as const).map((section) => (
				<TriggersGroup
					key={section}
					section={section}
					triggers={listed}
					editable
					onOpen={(key) => setOpen({ key })}
					onAdd={() => setOpen({ adding: section })}
				/>
			))}
			{actions.create.error && (
				<Alert variant="destructive">{failureMessage(actions.create.error)}</Alert>
			)}
			{/* At the foot, once it has been set up, where a form ends. */}
			<div className="flex justify-end gap-2">
				<Button variant="secondary" onClick={onCancel} disabled={actions.create.isPending}>
					Cancel
				</Button>
				<Button onClick={() => void create()} disabled={!ready || actions.create.isPending}>
					Create automation
				</Button>
			</div>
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

/**
 * An automation's instructions, written straight into, under a label inside
 * the card, with what to say and how much room is left under it while they may
 * be changed.
 */
export function InstructionsCard({
	value,
	...field
}: { value: string } & Omit<ComponentProps<"textarea">, "id" | "className" | "value">) {
	const id = useId();
	return (
		<SettingsGroup
			className="flex flex-col gap-1 p-1"
			note={field.readOnly ? undefined : instructionsNote(value)}
		>
			<label htmlFor={id} className="px-2.5 pt-2 text-muted-foreground text-xs">
				Instructions
			</label>
			<Textarea
				id={id}
				value={value}
				maxLength={MAX_AUTOMATION_INSTRUCTIONS_CHARACTERS}
				placeholder="What it should do each time it runs."
				className="min-h-48"
				{...field}
			/>
		</SettingsGroup>
	);
}

/** The note under an automation's instructions while they are written: what to say, and how much room is left. */
export function instructionsNote(instructions: string): string {
	return `Say what to look at, what to do, and what a good result looks like. ${characterCount(instructions.length, MAX_AUTOMATION_INSTRUCTIONS_CHARACTERS)}.`;
}

export function DeleteAutomation({
	placed,
	open,
	onOpenChange,
	onDeleted,
}: {
	placed: PlacedAutomation;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	onDeleted: () => void;
}) {
	const actions = useAutomationActions();
	return (
		<DeleteDialog
			open={open}
			onOpenChange={onOpenChange}
			title={`Delete ${placed.automation.name}?`}
			description="It stops running. Runs already in its feed stay there."
			pending={actions.remove.isPending}
			error={actions.remove.error ? failureMessage(actions.remove.error) : undefined}
			onDelete={async () => {
				try {
					await actions.remove.mutateAsync({
						projectId: placed.automation.projectId,
						automationId: placed.automation.id,
					});
				} catch {
					return;
				}
				onDeleted();
			}}
		/>
	);
}
