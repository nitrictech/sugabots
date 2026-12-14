import {
	type AskedQuestion,
	answerMismatch,
	type QuestionContent,
	type QuestionField,
	type QuestionForm,
	type ToolCallPart,
} from "@sugabots/contracts";
import { type FormEvent, useId, useState } from "react";
import { useAnswerQuestion } from "@/lib/chat-query.ts";
import { useWorkspaceApprovals } from "@/lib/chats.ts";
import type { MarkedConnector } from "@/lib/connectors.ts";
import { failureMessage } from "@/lib/failure.ts";
import { connectorLabel, splitToolKey } from "@/lib/tool-names.ts";
import { Button, buttonVariants } from "@/ui/button.tsx";
import {
	Card,
	CardContent,
	CardDescription,
	CardFooter,
	CardHeader,
	CardTitle,
} from "@/ui/card.tsx";
import { Checkbox } from "@/ui/checkbox.tsx";
import {
	Field,
	FieldContent,
	FieldDescription,
	FieldError,
	FieldGroup,
	FieldLabel,
	FieldLegend,
	FieldSet,
} from "@/ui/field.tsx";
import { Input } from "@/ui/input.tsx";
import { RadioGroup, RadioGroupItem } from "@/ui/radio-group.tsx";
import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/ui/select.tsx";
import { Textarea } from "@/ui/textarea.tsx";

/*
 * A connector's question to the member a reply acts for, asked partway
 * through one of its calls: a form to fill in, or a page to open for what
 * mustn't pass through Sugabots, such as a sign-in. The call waits on it, so
 * it shows only to that member, and only while it waits; once answered it is
 * a line in the reply's work line.
 */

/**
 * The question `call` waits on, for its asker reading the chat: what it asks
 * comes from their own approvals, as the chat shows everyone else only that it
 * waits. Nothing until those have loaded it.
 */
export function ChatQuestionCard({
	call,
	chatId,
	connector,
}: {
	call: ToolCallPart;
	chatId: string;
	connector?: MarkedConnector | undefined;
}) {
	const approvals = useWorkspaceApprovals();
	const question = approvals.data?.waiting.find((request) => request.call.id === call.id)?.question;
	if (!question || question.id !== call.question?.id) return null;
	return (
		<ConnectorQuestionCard
			key={question.id}
			call={call}
			question={question}
			chatId={chatId}
			connector={connector}
		/>
	);
}

export function ConnectorQuestionCard({
	call,
	question,
	chatId,
	connector,
}: {
	call: ToolCallPart;
	question: AskedQuestion;
	chatId: string;
	connector?: MarkedConnector | undefined;
}) {
	const answer = useAnswerQuestion(chatId, call);
	const source = connectorLabel(splitToolKey(call.tool).handle, connector?.name);
	// The answer stays given from when it is sent until the chat's events say the question settled.
	const sent = answer.isPending || answer.isSuccess;
	const failure = answer.error ? failureMessage(answer.error) : undefined;
	return (
		<Card size="sm" aria-label={`Question from ${source}`}>
			<CardHeader>
				<CardTitle>{source} asks</CardTitle>
				<CardDescription>{question.message}</CardDescription>
			</CardHeader>
			{question.request.mode === "form" ? (
				<FormAnswer
					form={question.request.form}
					sent={sent}
					failure={failure}
					onAnswer={answer.mutate}
				/>
			) : (
				<PageAnswer
					url={question.request.url}
					sent={sent}
					failure={failure}
					onAnswer={answer.mutate}
				/>
			)}
		</Card>
	);
}

type Answering = {
	sent: boolean;
	/** Why the last answer wasn't taken, for the member to read. */
	failure: string | undefined;
	onAnswer: (
		answer: { action: "accept"; content?: QuestionContent } | { action: "decline" },
	) => void;
};

/** The form to fill in, sent when it fills in as the server asked, or declined. */
function FormAnswer({ form, sent, failure, onAnswer }: Answering & { form: QuestionForm }) {
	const [values, setValues] = useState(() => startingValues(form));
	const [mismatch, setMismatch] = useState<string>();
	const send = (event: FormEvent) => {
		event.preventDefault();
		const content = contentOf(form, values);
		const problem = answerMismatch(form, content);
		setMismatch(problem);
		if (!problem) onAnswer({ action: "accept", content });
	};
	const error = mismatch ?? failure;
	const formId = useId();
	return (
		<>
			<CardContent>
				<form id={formId} onSubmit={send} noValidate>
					<FieldGroup>
						{form.fields.map(({ name, required, field }) => (
							<QuestionInput
								key={name}
								field={field}
								required={required}
								value={values[name]}
								onChange={(value) => setValues((was) => ({ ...was, [name]: value }))}
							/>
						))}
						{error && <FieldError>{error}</FieldError>}
					</FieldGroup>
				</form>
			</CardContent>
			<CardFooter>
				<Button type="submit" form={formId} disabled={sent}>
					Send
				</Button>
				<Button
					type="button"
					variant="outline"
					disabled={sent}
					onClick={() => onAnswer({ action: "decline" })}
				>
					Decline
				</Button>
			</CardFooter>
		</>
	);
}

/**
 * The page to open, its whole address shown, wrapped, before it is opened and
 * its site named, opened only when the member chooses to, in a tab of its own. Done
 * tells the server they finished there.
 */
function PageAnswer({ url, sent, failure, onAnswer }: Answering & { url: string }) {
	const id = useId();
	const [opened, setOpened] = useState(false);
	return (
		<>
			<CardContent>
				<Field>
					<FieldLabel htmlFor={id}>Page</FieldLabel>
					<Textarea id={id} readOnly value={url} aria-describedby={`${id}-site`} />
					<FieldDescription id={`${id}-site`}>
						Opens {new URL(url).host} in a new tab.
					</FieldDescription>
					{failure && <FieldError>{failure}</FieldError>}
				</Field>
			</CardContent>
			<CardFooter>
				{opened ? (
					<Button disabled={sent} onClick={() => onAnswer({ action: "accept" })}>
						Done
					</Button>
				) : (
					<a
						href={url}
						target="_blank"
						rel="noopener noreferrer"
						className={buttonVariants()}
						onClick={() => setOpened(true)}
					>
						Open page
					</a>
				)}
				<Button variant="outline" disabled={sent} onClick={() => onAnswer({ action: "decline" })}>
					Decline
				</Button>
			</CardFooter>
		</>
	);
}

/** What a field holds while it's filled in: text as typed, or the choices made. */
type FieldValue = string | boolean | readonly string[];

function QuestionInput({
	field,
	required,
	value,
	onChange,
}: {
	field: QuestionField;
	required: boolean;
	value: FieldValue | undefined;
	onChange: (value: FieldValue) => void;
}) {
	const id = useId();
	const label = required ? field.label : `${field.label} (optional)`;
	const help = field.description && (
		<FieldDescription id={`${id}-help`}>{field.description}</FieldDescription>
	);
	const describedBy = field.description ? `${id}-help` : undefined;
	switch (field.kind) {
		case "boolean":
			return (
				<Field orientation="horizontal">
					<Checkbox
						id={id}
						checked={value === true}
						onCheckedChange={(checked) => onChange(checked)}
						aria-describedby={describedBy}
					/>
					<FieldContent>
						<FieldLabel htmlFor={id}>{field.label}</FieldLabel>
						{help}
					</FieldContent>
				</Field>
			);
		case "choices": {
			const chosen = Array.isArray(value) ? value : [];
			return (
				<FieldSet>
					<FieldLegend variant="label">{label}</FieldLegend>
					{help}
					<FieldGroup data-slot="checkbox-group">
						{field.options.map((option) => (
							<Field key={option.value} orientation="horizontal">
								<Checkbox
									id={`${id}-${option.value}`}
									checked={chosen.includes(option.value)}
									onCheckedChange={(checked) =>
										onChange(
											checked
												? [...chosen, option.value]
												: chosen.filter((kept) => kept !== option.value),
										)
									}
								/>
								<FieldLabel htmlFor={`${id}-${option.value}`}>{option.label}</FieldLabel>
							</Field>
						))}
					</FieldGroup>
				</FieldSet>
			);
		}
		case "choice":
			return field.options.length <= MOST_OPTIONS_SHOWN ? (
				<FieldSet>
					<FieldLegend variant="label">{label}</FieldLegend>
					{help}
					<RadioGroup value={typeof value === "string" ? value : ""} onValueChange={onChange}>
						{field.options.map((option) => (
							<Field key={option.value} orientation="horizontal">
								<RadioGroupItem value={option.value} id={`${id}-${option.value}`} />
								<FieldLabel htmlFor={`${id}-${option.value}`}>{option.label}</FieldLabel>
							</Field>
						))}
					</RadioGroup>
				</FieldSet>
			) : (
				<Field>
					<FieldLabel htmlFor={id}>{label}</FieldLabel>
					<Select
						items={field.options}
						value={typeof value === "string" && value ? value : null}
						onValueChange={(chosen) => onChange(chosen ?? "")}
					>
						<SelectTrigger id={id} aria-describedby={describedBy}>
							<SelectValue placeholder="Choose one" />
						</SelectTrigger>
						<SelectContent>
							<SelectGroup>
								{field.options.map((option) => (
									<SelectItem key={option.value} value={option.value}>
										{option.label}
									</SelectItem>
								))}
							</SelectGroup>
						</SelectContent>
					</Select>
					{help}
				</Field>
			);
		case "number":
			return (
				<Field>
					<FieldLabel htmlFor={id}>{label}</FieldLabel>
					<Input
						id={id}
						type="number"
						inputMode={field.integer ? "numeric" : "decimal"}
						step={field.integer ? 1 : "any"}
						min={field.minimum}
						max={field.maximum}
						value={typeof value === "string" ? value : ""}
						onChange={(event) => onChange(event.target.value)}
						aria-describedby={describedBy}
					/>
					{help}
				</Field>
			);
		case "text":
			return (
				<Field>
					<FieldLabel htmlFor={id}>{label}</FieldLabel>
					<Input
						id={id}
						type={field.format ? INPUT_TYPES[field.format] : "text"}
						minLength={field.minLength}
						maxLength={field.maxLength}
						value={typeof value === "string" ? value : ""}
						onChange={(event) => onChange(event.target.value)}
						aria-describedby={describedBy}
					/>
					{help}
				</Field>
			);
	}
}

/** Past this many options, a single choice is a dropdown rather than listed on the card. */
const MOST_OPTIONS_SHOWN = 4;

const INPUT_TYPES = {
	email: "email",
	uri: "url",
	date: "date",
	"date-time": "datetime-local",
} as const;

/**
 * Each field as it starts: the server's default, or empty. An optional yes or
 * no with no default starts unanswered, so leaving it alone doesn't say no.
 */
function startingValues(form: QuestionForm): Record<string, FieldValue | undefined> {
	return Object.fromEntries(
		form.fields.map(({ name, required, field }) => [name, startingValue(field, required)]),
	);
}

function startingValue(field: QuestionField, required: boolean): FieldValue | undefined {
	switch (field.kind) {
		case "boolean":
			return field.default ?? (required ? false : undefined);
		case "choices":
			return field.default ?? [];
		case "number":
			return field.default === undefined ? "" : String(field.default);
		case "text":
			return field.default !== undefined && field.format === "date-time"
				? localDateTime(field.default)
				: (field.default ?? "");
		case "choice":
			return field.default ?? "";
	}
}

/**
 * The form's values as the server reads them: numbers as numbers, a date and
 * time as an instant, and a field left empty, or a multi-select with nothing
 * chosen, left out.
 */
function contentOf(
	form: QuestionForm,
	values: Record<string, FieldValue | undefined>,
): QuestionContent {
	const content: Record<string, QuestionContent[string]> = {};
	for (const { name, field } of form.fields) {
		const value = values[name];
		if (value === undefined || value === "" || (Array.isArray(value) && value.length === 0))
			continue;
		if (field.kind === "number" && typeof value === "string") content[name] = Number(value);
		else if (field.kind === "text" && field.format === "date-time" && typeof value === "string")
			content[name] = instantOf(value);
		else if (typeof value === "boolean" || typeof value === "string") content[name] = value;
		else content[name] = [...value];
	}
	return content;
}

/** A date and time picked on the member's clock, as the instant it names. */
function instantOf(localValue: string): string {
	const instant = new Date(localValue);
	return Number.isNaN(instant.getTime()) ? localValue : instant.toISOString();
}

/** An instant as a `datetime-local` input shows it, on the member's clock. */
function localDateTime(instant: string): string {
	const at = new Date(instant);
	if (Number.isNaN(at.getTime())) return "";
	const local = new Date(at.getTime() - at.getTimezoneOffset() * 60_000);
	return local.toISOString().slice(0, 16);
}
