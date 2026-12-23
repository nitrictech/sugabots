import { Trash } from "@nitric/suga-icons";
import {
	MAX_WEBHOOK_FILTER_TESTS,
	MAX_WEBHOOK_FILTER_TEXT_CHARACTERS,
	MAX_WEBHOOK_FILTER_VALUES,
	type WebhookFilterTest,
	webhookFilterTestSchema,
} from "@sugabots/contracts";
import { Option, Schema } from "effect";
import { useId, useState } from "react";
import { failureMessage } from "@/lib/failure.ts";
import { useSaving } from "@/lib/saving.ts";
import {
	SettingsAddRow,
	SettingsGroup,
	SettingsRow,
	SettingsRowAlert,
} from "@/ui/patterns/settings-page.tsx";
import { Button } from "@/ui/primitives/button.tsx";
import {
	Field,
	FieldDescription,
	FieldLabel,
	FieldLegend,
	FieldSet,
} from "@/ui/primitives/field.tsx";
import { IconButton } from "@/ui/primitives/icon-button.tsx";
import { Input } from "@/ui/primitives/input.tsx";
import { Row } from "@/ui/primitives/layout.tsx";
import { ListRow } from "@/ui/primitives/list-row.tsx";
import { useButtonSize } from "@/ui/primitives/media.ts";
import { Textarea } from "@/ui/primitives/textarea.tsx";
import { Text } from "@/ui/primitives/typography.tsx";

const decodeFilterTest = Schema.decodeOption(webhookFilterTestSchema);

/** Edit one webhook test at a time. A failed save leaves the draft open for another try. */
export function FilterGroup({
	filter,
	onChange,
	onEditingChange,
}: {
	filter: readonly WebhookFilterTest[];
	onChange: (filter: WebhookFilterTest[]) => Promise<unknown>;
	onEditingChange?: (editing: boolean) => void;
}) {
	const [editing, setEditing] = useState<number | "new">();
	const saving = useSaving();
	const { pending } = saving;
	async function save(next: WebhookFilterTest[]) {
		if (!(await saving.save(() => onChange(next)))) return;
		setEditing(undefined);
		onEditingChange?.(false);
	}
	function beginEditing(target: number | "new") {
		setEditing(target);
		onEditingChange?.(true);
	}
	function cancel() {
		setEditing(undefined);
		onEditingChange?.(false);
		saving.clearFailure();
	}
	return (
		<SettingsGroup
			headingLevel={3}
			label="Filter"
			note="Every test must pass. Join JSON keys with dots, as in data.labels.name. Commas and whitespace count as part of a value."
		>
			{filter.map((filterTest, index) =>
				editing === index ? (
					<FilterTestEditor
						key={JSON.stringify(filterTest)}
						filterTest={filterTest}
						pending={pending}
						onSave={(next) => void save(filter.map((saved, at) => (at === index ? next : saved)))}
						onCancel={cancel}
					/>
				) : (
					<SettingsRow
						// biome-ignore lint/suspicious/noArrayIndexKey: saved rows hold no drafts; the active editor is keyed by its test.
						key={index}
						className="max-sm:flex-col max-sm:items-stretch max-sm:gap-2"
						label={<code className="whitespace-pre-wrap wrap-anywhere">{filterTest.path}</code>}
						sub={
							<code className="whitespace-pre-wrap wrap-anywhere">
								{filterTest.oneOf.map((value) => JSON.stringify(value)).join(", ")}
							</code>
						}
						trailing={
							<Row gap={2} justify="end">
								<Button
									type="button"
									variant="secondary"
									size="sm"
									aria-label={`Edit test ${index + 1}`}
									disabled={pending || editing !== undefined}
									onClick={() => beginEditing(index)}
								>
									Edit
								</Button>
								<IconButton
									label={`Remove test ${index + 1}`}
									disabled={pending || editing !== undefined}
									onClick={() => void save(filter.filter((_, at) => at !== index))}
								>
									<Trash />
								</IconButton>
							</Row>
						}
					/>
				),
			)}
			{editing === "new" ? (
				<FilterTestEditor
					pending={pending}
					onSave={(next) => void save([...filter, next])}
					onCancel={cancel}
				/>
			) : editing === undefined && !pending && filter.length < MAX_WEBHOOK_FILTER_TESTS ? (
				<SettingsAddRow label="Add test" onClick={() => beginEditing("new")} />
			) : null}
			{filter.length >= MAX_WEBHOOK_FILTER_TESTS && (
				<ListRow variant="message">
					<Text as="p" tone="muted" size="xs">
						At most {MAX_WEBHOOK_FILTER_TESTS} tests.
					</Text>
				</ListRow>
			)}
			{saving.failure !== undefined && (
				<SettingsRowAlert>{failureMessage(saving.failure)}</SettingsRowAlert>
			)}
		</SettingsGroup>
	);
}

function FilterTestEditor({
	filterTest,
	pending,
	onSave,
	onCancel,
}: {
	filterTest?: WebhookFilterTest;
	pending: boolean;
	onSave: (filterTest: WebhookFilterTest) => void;
	onCancel: () => void;
}) {
	const buttonSize = useButtonSize();
	const pathId = useId();
	const valuesHintId = useId();
	const [path, setPath] = useState(filterTest?.path ?? "");
	const [values, setValues] = useState(() =>
		(filterTest?.oneOf ?? [""]).map((text) => ({ id: crypto.randomUUID(), text })),
	);
	const decoded = decodeFilterTest({ path, oneOf: values.map((value) => value.text) });
	const acceptedValues = (
		<FieldSet className="min-w-0 gap-2">
			<FieldLegend variant="label">Accepted values</FieldLegend>
			<FieldDescription id={valuesHintId}>
				Any one value can match. Leave a value blank to match an empty string.
			</FieldDescription>
			{values.map((value, index) => (
				<Row key={value.id} gap={2}>
					<Textarea
						aria-label={`Accepted value ${index + 1}`}
						aria-describedby={valuesHintId}
						value={value.text}
						maxLength={MAX_WEBHOOK_FILTER_TEXT_CHARACTERS}
						spellCheck={false}
						onChange={(event) =>
							setValues(
								values.map((saved, at) =>
									at === index ? { ...saved, text: event.target.value } : saved,
								),
							)
						}
					/>
					<IconButton
						label={`Remove value ${index + 1}`}
						disabled={pending || values.length === 1}
						onClick={() => setValues(values.filter((_, at) => at !== index))}
					>
						<Trash />
					</IconButton>
				</Row>
			))}
			{values.length < MAX_WEBHOOK_FILTER_VALUES && (
				<Button
					type="button"
					variant="secondary"
					size="sm"
					className="self-start"
					onClick={() => setValues([...values, { id: crypto.randomUUID(), text: "" }])}
				>
					Add value
				</Button>
			)}
		</FieldSet>
	);

	return (
		<ListRow variant="message">
			<FieldSet disabled={pending} className="min-w-0">
				<legend className="sr-only">{filterTest ? "Edit test" : "New test"}</legend>
				<Field>
					<FieldLabel htmlFor={pathId}>JSON path</FieldLabel>
					<Input
						id={pathId}
						autoFocus
						value={path}
						onChange={(event) => setPath(event.target.value)}
						onKeyDown={(event) => {
							// Only Save test commits the draft. Enter mustn't submit the surrounding trigger.
							if (event.key === "Enter") event.preventDefault();
						}}
						maxLength={MAX_WEBHOOK_FILTER_TEXT_CHARACTERS}
						autoComplete="off"
						spellCheck={false}
						placeholder="data.labels.name"
					/>
				</Field>
				{acceptedValues}
				<Row wrap justify="end" gap={2}>
					<Button size={buttonSize} type="button" variant="secondary" onClick={onCancel}>
						Cancel test
					</Button>
					<Button
						size={buttonSize}
						type="button"
						disabled={pending || Option.isNone(decoded)}
						onClick={() => {
							if (Option.isSome(decoded)) onSave(decoded.value);
						}}
					>
						Save test
					</Button>
				</Row>
			</FieldSet>
		</ListRow>
	);
}
