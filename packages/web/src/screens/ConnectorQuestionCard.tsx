import {
	type AskedQuestion,
	answerMismatch,
	type QuestionContent,
	type QuestionField,
	type QuestionForm,
	type ToolCallPart,
} from "@sugabots/contracts";
import { isApiFailure } from "@sugabots/sdk";
import { Link } from "@tanstack/react-router";
import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { useAnswerQuestion } from "@/lib/chat-query.ts";
import { useWorkspaceApprovals } from "@/lib/chats.ts";
import type { MarkedConnector } from "@/lib/connectors.ts";
import { failureMessage } from "@/lib/failure.ts";
import { connectorLabel, splitToolKey } from "@/lib/tool-names.ts";
import { Button, buttonVariants } from "@/ui/primitives/button.tsx";
import {
	Card,
	CardContent,
	CardDescription,
	CardFooter,
	CardHeader,
	CardTitle,
} from "@/ui/primitives/card.tsx";
import { Checkbox } from "@/ui/primitives/checkbox.tsx";
import {
	Field,
	FieldContent,
	FieldDescription,
	FieldError,
	FieldGroup,
	FieldLabel,
	FieldLegend,
	FieldSet,
} from "@/ui/primitives/field.tsx";
import { Input } from "@/ui/primitives/input.tsx";
import { RadioGroup, RadioGroupItem } from "@/ui/primitives/radio-group.tsx";
import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/ui/primitives/select.tsx";
import { Textarea } from "@/ui/primitives/textarea.tsx";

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
 * waits. The question last found stays while the chat still shows it waiting,
 * as its approvals can move on first, such as just after it is answered; one
 * not yet listed is read again once, and still not listed, can't be answered.
 * Only approvals that can't be read show an error.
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
	const source = sourceOf(call, connector);
	const waitingId = call.question?.id;
	const listed = approvals.data?.waiting.find((request) => request.call.id === call.id)?.question;
	const [lastFound, setLastFound] = useState<AskedQuestion>();
	const found = listed?.id === waitingId ? listed : undefined;
	useEffect(() => {
		if (found) setLastFound(found);
	}, [found]);
	const question = found ?? (lastFound?.id === waitingId ? lastFound : undefined);
	const { refetch } = approvals;
	const notListed = !question && approvals.isSuccess;
	const [readAgainFor, setReadAgainFor] = useState<string>();
	useEffect(() => {
		if (!notListed || !waitingId) return;
		void refetch().then(() => setReadAgainFor(waitingId));
	}, [notListed, waitingId, refetch]);
	if (question) {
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
	if (notListed && readAgainFor === waitingId) {
		return (
			<Card size="sm" role="region" aria-label={`Question from ${source}`}>
				<CardHeader>
					<CardTitle>{source} asks</CardTitle>
					<CardDescription>This question can no longer be answered.</CardDescription>
				</CardHeader>
			</Card>
		);
	}
	if (approvals.isError) {
		return (
			<Card size="sm" role="region" aria-label={`Question from ${source}`}>
				<CardHeader>
					<CardTitle>{source} asks</CardTitle>
					<CardDescription>The question couldn't be loaded.</CardDescription>
				</CardHeader>
				<CardFooter>
					<Button
						variant="outline"
						disabled={approvals.isFetching}
						onClick={() => void approvals.refetch()}
					>
						{approvals.isFetching ? "Trying again…" : "Try again"}
					</Button>
				</CardFooter>
			</Card>
		);
	}
	return (
		<Card size="sm" role="region" aria-label={`Question from ${source}`} aria-busy>
			<CardHeader>
				<CardTitle>{source} asks</CardTitle>
				<CardDescription>Loading the question…</CardDescription>
			</CardHeader>
		</Card>
	);
}

/** What the card names as asking: the connector, by its name where the page knows it. */
function sourceOf(call: ToolCallPart, connector: MarkedConnector | undefined): string {
	return connectorLabel(splitToolKey(call.tool).handle, connector?.name);
}

/** How an answer sent from a card went, as far as the page showing it knows. */
export type AnswerOutcome = "sent" | "declined" | "closed";

/** `MouseEvent.button` for the middle button, whose click opens a link in a new tab. */
const MIDDLE_BUTTON = 1;

export function ConnectorQuestionCard({
	call,
	question,
	chatId,
	connector,
	context,
	onAnswering,
}: {
	call: ToolCallPart;
	question: AskedQuestion;
	/** The chat it was asked in, read again once it is answered; none when the member can't reach it. */
	chatId: string | null;
	connector?: MarkedConnector | undefined;
	/** Where and when it was asked, for a page that lists it away from its chat. */
	context?: ReactNode;
	/**
	 * Told as an answer goes how it went, before the question can leave the
	 * page: `closed` if it closed before the answer reached it, `undefined` if
	 * the answer failed another way and can be sent again.
	 */
	onAnswering?: (outcome: AnswerOutcome | undefined) => void;
}) {
	const answer = useAnswerQuestion(chatId, { callId: call.id, id: question.id });
	const source = sourceOf(call, connector);
	// The answer stays given from when it is sent until the chat's events say the question settled.
	const sent = answer.isPending || answer.isSuccess;
	const failure = answer.error ? failureMessage(answer.error) : undefined;
	const send = (given: Parameters<Answering["onAnswer"]>[0]) => {
		onAnswering?.(given.action === "decline" ? "declined" : "sent");
		// A promise, unlike mutate's callbacks, still settles once the question has
		// left the page, so a refused answer is never left shown as sent.
		answer
			.mutateAsync(given)
			.catch((error: unknown) =>
				onAnswering?.(isApiFailure(error) && error._tag === "Conflict" ? "closed" : undefined),
			);
	};
	return (
		<Card size="sm" role="region" aria-label={`Question from ${source}`}>
			<CardHeader>
				<CardTitle>{source} asks</CardTitle>
				<CardDescription>{question.message}</CardDescription>
				{context && <CardDescription>{context}</CardDescription>}
			</CardHeader>
			{/* The button that sent it is locked, so the answer is announced. */}
			<span role="status" className="sr-only">
				{answer.isSuccess &&
					(answer.variables.action === "decline" ? "Question declined" : "Answer sent")}
			</span>
			{question.request.mode === "form" ? (
				<FormAnswer form={question.request.form} sent={sent} failure={failure} onAnswer={send} />
			) : (
				<PageAnswer url={question.request.url} sent={sent} failure={failure} onAnswer={send} />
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
					{/* Sent, the answer stands: its fields lock with its buttons. */}
					<FieldSet disabled={sent}>
						<FieldGroup>
							{form.fields.map(({ name, required, field }) => (
								<QuestionInput
									key={name}
									field={field}
									required={required}
									value={values[name]}
									locked={sent}
									onChange={(value) => setValues((was) => ({ ...was, [name]: value }))}
								/>
							))}
							{error && <FieldError>{error}</FieldError>}
						</FieldGroup>
					</FieldSet>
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
 * The page to open: its whole address, wrapped, and its site named, before
 * anything opens. It opens only when the member chooses, in a tab of its own;
 * then Done, which focus moves to, tells the server they finished there, and
 * the page can still be opened again.
 */
function PageAnswer({ url, sent, failure, onAnswer }: Answering & { url: string }) {
	const id = useId();
	const [opened, setOpened] = useState(false);
	const done = useRef<HTMLButtonElement>(null);
	useEffect(() => {
		if (opened) done.current?.focus();
	}, [opened]);
	const site = URL.canParse(url) ? new URL(url).host : url;
	return (
		<>
			<CardContent>
				<Field>
					<FieldLabel htmlFor={id}>Page</FieldLabel>
					<Textarea id={id} readOnly value={url} aria-describedby={`${id}-site`} />
					<FieldDescription id={`${id}-site`}>Opens {site} in a new tab.</FieldDescription>
					{failure && <FieldError>{failure}</FieldError>}
				</Field>
			</CardContent>
			<CardFooter>
				{opened && (
					<Button ref={done} disabled={sent} onClick={() => onAnswer({ action: "accept" })}>
						Done
					</Button>
				)}
				<Link
					to={url}
					target="_blank"
					rel="noopener noreferrer"
					className={buttonVariants({ variant: opened ? "outline" : "default" })}
					onClick={() => setOpened(true)}
					// Opened in a new tab with a middle click, it is opened all the same.
					onAuxClick={(event) => {
						if (event.button === MIDDLE_BUTTON) setOpened(true);
					}}
				>
					{opened ? "Open again" : "Open page"}
				</Link>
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
	locked,
	onChange,
}: {
	field: QuestionField;
	required: boolean;
	value: FieldValue | undefined;
	/** Whether the answer was sent, which a fieldset can't lock Base UI's checkboxes and radios for. */
	locked: boolean;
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
			// An optional yes or no with no default can be left unanswered, which a checkbox can't show.
			if (!required && field.default === undefined) {
				const picked = value === true ? "yes" : value === false ? "no" : "";
				return (
					<FieldSet>
						<FieldLegend variant="label">{label}</FieldLegend>
						{help}
						<RadioGroup
							value={picked}
							disabled={locked}
							onValueChange={(chosen) => onChange(chosen === "yes")}
						>
							{(["yes", "no"] as const).map((choice) => (
								<Field key={choice} orientation="horizontal">
									<RadioGroupItem value={choice} id={`${id}-${choice}`} />
									<FieldLabel htmlFor={`${id}-${choice}`}>
										{choice === "yes" ? "Yes" : "No"}
									</FieldLabel>
								</Field>
							))}
						</RadioGroup>
					</FieldSet>
				);
			}
			return (
				<Field orientation="horizontal">
					<Checkbox
						id={id}
						disabled={locked}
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
						{field.options.map((option, index) => (
							<Field key={option.value} orientation="horizontal">
								<Checkbox
									id={`${id}-option-${index}`}
									disabled={locked}
									checked={chosen.includes(option.value)}
									onCheckedChange={(checked) =>
										onChange(
											checked
												? [...chosen, option.value]
												: chosen.filter((kept) => kept !== option.value),
										)
									}
								/>
								<FieldLabel htmlFor={`${id}-option-${index}`}>{option.label}</FieldLabel>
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
					<RadioGroup
						value={typeof value === "string" ? value : ""}
						disabled={locked}
						onValueChange={onChange}
					>
						{field.options.map((option, index) => (
							<Field key={option.value} orientation="horizontal">
								<RadioGroupItem value={option.value} id={`${id}-option-${index}`} />
								<FieldLabel htmlFor={`${id}-option-${index}`}>{option.label}</FieldLabel>
							</Field>
						))}
					</RadioGroup>
				</FieldSet>
			) : (
				<Field>
					<FieldLabel htmlFor={id}>{label}</FieldLabel>
					<Select
						disabled={locked}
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
						// Left to the browser, which shows what's typed even when it can't read it as a
						// number, and reports that as empty, so it is kept apart.
						defaultValue={typeof value === "string" ? value : undefined}
						onChange={(event) =>
							onChange(event.target.validity.badInput ? NOT_A_NUMBER : event.target.value)
						}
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

/** What a number field holds while what's typed in it isn't a number, which its check refuses. */
const NOT_A_NUMBER = "not a number";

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
		if (field.kind === "number" && typeof value === "string")
			content[name] = Number.isFinite(Number(value)) ? Number(value) : value;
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
