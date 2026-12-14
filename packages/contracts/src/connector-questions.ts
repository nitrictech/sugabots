import { DisplayName, type UserText, userText } from "@sugabots/errors";
import { Schema } from "effect";
import { isoTimestampSchema } from "./timestamps.ts";
import { uuidSchema } from "./uuid.ts";

/**
 * Connector questions: a connector's MCP server asking the member a turn acts
 * for, its asker, for input partway through a tool call (MCP's elicitation).
 * The server asks with a form to fill in or a page to open; the asker answers,
 * declines, or the question closes unanswered.
 */

/** A choice of a single- or multi-select field: what is sent, and what the asker reads. */
export const questionOptionSchema = Schema.Struct({
	value: Schema.String,
	label: Schema.String,
});

const fieldText = {
	/** What the field is called; the field's name when the server gave none. */
	label: Schema.String,
	description: Schema.optional(Schema.String),
};

/** How long a call waits for its question to be answered, after which nobody can answer it. */
export const ANSWER_WITHIN_MINUTES = 10;

/** A length or count a form may limit a field to. */
export const lengthSchema = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

/** The text formats a server may ask for, as MCP names them. */
const textFormatSchema = Schema.Literals(["email", "uri", "date", "date-time"]);

/**
 * One field of a question's form: the flat JSON Schema properties MCP allows
 * in a form, read into the kinds a member fills in.
 */
export const questionFieldSchema = Schema.Union([
	Schema.Struct({
		kind: Schema.Literal("text"),
		...fieldText,
		format: Schema.optional(textFormatSchema),
		minLength: Schema.optional(lengthSchema),
		maxLength: Schema.optional(lengthSchema),
		default: Schema.optional(Schema.String),
	}),
	Schema.Struct({
		kind: Schema.Literal("number"),
		...fieldText,
		/** Whether only whole numbers are accepted. */
		integer: Schema.Boolean,
		minimum: Schema.optional(Schema.Finite),
		maximum: Schema.optional(Schema.Finite),
		default: Schema.optional(Schema.Finite),
	}),
	Schema.Struct({
		kind: Schema.Literal("boolean"),
		...fieldText,
		default: Schema.optional(Schema.Boolean),
	}),
	Schema.Struct({
		kind: Schema.Literal("choice"),
		...fieldText,
		options: Schema.NonEmptyArray(questionOptionSchema),
		default: Schema.optional(Schema.String),
	}),
	Schema.Struct({
		kind: Schema.Literal("choices"),
		...fieldText,
		options: Schema.NonEmptyArray(questionOptionSchema),
		minItems: Schema.optional(lengthSchema),
		maxItems: Schema.optional(lengthSchema),
		default: Schema.optional(Schema.Array(Schema.String)),
	}),
]);

export type QuestionField = typeof questionFieldSchema.Type;

/** A form to fill in, its fields in the server's order. */
export const questionFormSchema = Schema.Struct({
	fields: Schema.Array(
		Schema.Struct({
			/** The property the server reads the value from. */
			name: Schema.String,
			required: Schema.Boolean,
			field: questionFieldSchema,
		}),
	),
});

export type QuestionForm = typeof questionFormSchema.Type;

/**
 * What the server asks for: a form to fill in, or a page to open, for what
 * mustn't pass through Sugabots, such as a secret or a sign-in.
 */
export const questionRequestSchema = Schema.Union([
	Schema.Struct({ mode: Schema.Literal("form"), form: questionFormSchema }),
	Schema.Struct({ mode: Schema.Literal("url"), url: Schema.String }),
]);

export type QuestionRequest = typeof questionRequestSchema.Type;

/** A value a form's field takes. */
export const questionValueSchema = Schema.Union([
	Schema.String,
	Schema.Finite,
	Schema.Boolean,
	Schema.Array(Schema.String),
]);

export type QuestionValue = typeof questionValueSchema.Type;

/** A filled-in form: each field's value by its name. */
export const questionContentSchema = Schema.Record(Schema.String, questionValueSchema);

export type QuestionContent = typeof questionContentSchema.Type;

/**
 * The asker's answer: the form filled in, or, for a page, that they finished
 * there; or that they turned the question down.
 */
export const questionAnswerSchema = Schema.Union([
	Schema.Struct({
		action: Schema.Literal("accept"),
		content: Schema.optional(questionContentSchema),
	}),
	Schema.Struct({ action: Schema.Literal("decline") }),
]);

export type QuestionAnswer = typeof questionAnswerSchema.Type;

/**
 * How a question stands: waiting for its asker, answered or declined by
 * them, or closed unanswered (see `QuestionClosure`).
 */
const questionStatusSchema = Schema.Literals(["pending", "answered", "declined", "closed"]);

export type QuestionStatus = typeof questionStatusSchema.Type;

/**
 * Why a question closed unanswered: its asker wrote a new message, the
 * turn was interrupted, nobody answered in time, or the call ended first,
 * as when the server gave up waiting.
 */
export const questionClosureSchema = Schema.Literals([
	"newMessage",
	"interrupted",
	"timedOut",
	"callEnded",
]);

export type QuestionClosure = typeof questionClosureSchema.Type;

/**
 * A connector's question as the tool call that asked it shows it to everyone
 * who reads the chat: whom it waits on and how it stands, without what it
 * asks, which only its asker is shown (see `askedQuestionSchema`).
 */
export const connectorQuestionSchema = Schema.Struct({
	id: uuidSchema,
	/** The member who answers it: the asker of the turn that made the call. */
	askerId: uuidSchema,
	askerName: Schema.String,
	status: questionStatusSchema,
	/** Why it closed unanswered; only on a `closed` question. */
	closedBecause: Schema.optional(questionClosureSchema),
	askedAt: isoTimestampSchema,
	/** When it was answered, declined or closed; null while it waits. */
	settledAt: Schema.NullOr(isoTimestampSchema),
});

export type ConnectorQuestion = typeof connectorQuestionSchema.Type;

/** A connector's question as its asker is shown it: what the server asks, too. */
export const askedQuestionSchema = Schema.Struct({
	...connectorQuestionSchema.fields,
	/** What the server says it needs, in its own words. */
	message: Schema.String,
	request: questionRequestSchema,
});

export type AskedQuestion = typeof askedQuestionSchema.Type;

/**
 * `content` without the fields left empty: blank text, or no choice made, which
 * answers nothing, so a required field left so is missing and an optional one
 * isn't sent.
 */
export function filledIn(content: QuestionContent): QuestionContent {
	return Object.fromEntries(
		Object.entries(content).filter(
			([, value]) => value !== "" && !(Array.isArray(value) && value.length === 0),
		),
	);
}

/**
 * Why `content` doesn't answer `form`, for its asker to read, or undefined
 * when it does: each value of a field the form has, of the field's kind and
 * within its limits, and every required field filled in.
 */
export function answerMismatch(
	form: QuestionForm,
	answered: QuestionContent,
): UserText | undefined {
	const content = filledIn(answered);
	const named = new Set(form.fields.map((entry) => entry.name));
	if (Object.keys(content).some((name) => !named.has(name)))
		return userText`The answer has a field the form doesn't ask for. Reload the question and answer it again.`;
	for (const { name, required, field } of form.fields) {
		const value = Object.hasOwn(content, name) ? content[name] : undefined;
		const label = DisplayName.fromRecord(field.label);
		if (value === undefined) {
			if (required) return userText`Fill in ${label}.`;
			continue;
		}
		const mismatch = valueMismatch(field, value);
		if (mismatch) return userText`${label}: ${mismatch}`;
	}
	return undefined;
}

/** Why `value` doesn't fit `field`, or undefined when it does. */
export function valueMismatch(field: QuestionField, value: QuestionValue): UserText | undefined {
	switch (field.kind) {
		case "text": {
			if (typeof value !== "string") return userText`enter text.`;
			const length = [...value].length;
			if (field.minLength !== undefined && length < field.minLength)
				return userText`enter at least ${field.minLength} characters.`;
			if (field.maxLength !== undefined && length > field.maxLength)
				return userText`enter at most ${field.maxLength} characters.`;
			return field.format && !fitsFormat(field.format, value)
				? FORMAT_MISMATCH[field.format]
				: undefined;
		}
		case "number": {
			if (typeof value !== "number") return userText`enter a number.`;
			if (field.integer && !Number.isInteger(value)) return userText`enter a whole number.`;
			if (field.minimum !== undefined && value < field.minimum)
				return userText`enter ${field.minimum} or more.`;
			if (field.maximum !== undefined && value > field.maximum)
				return userText`enter ${field.maximum} or less.`;
			return undefined;
		}
		case "boolean":
			return typeof value === "boolean" ? undefined : userText`choose yes or no.`;
		case "choice":
			return typeof value === "string" && field.options.some((option) => option.value === value)
				? undefined
				: userText`choose one of the options.`;
		case "choices": {
			if (!Array.isArray(value)) return userText`choose from the options.`;
			const offered = new Set(field.options.map((option) => option.value));
			if (value.some((chosen) => !offered.has(chosen))) return userText`choose from the options.`;
			if (new Set(value).size !== value.length) return userText`choose each option once.`;
			if (field.minItems !== undefined && value.length < field.minItems)
				return userText`choose at least ${field.minItems}.`;
			if (field.maxItems !== undefined && value.length > field.maxItems)
				return userText`choose at most ${field.maxItems}.`;
			return undefined;
		}
	}
}

const FORMAT_MISMATCH = {
	email: userText`enter an email address.`,
	uri: userText`enter a web address.`,
	date: userText`enter a date.`,
	"date-time": userText`enter a date and time.`,
} as const satisfies Record<typeof textFormatSchema.Type, UserText>;

const DATE = /^\d{4}-\d{2}-\d{2}$/;
/** RFC 3339's date-time, as JSON Schema's `date-time` format means it. */
const DATE_TIME =
	/^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d:[0-5]\d(\.\d+)?(Z|[+-]([01]\d|2[0-3]):[0-5]\d)$/i;

function fitsFormat(format: typeof textFormatSchema.Type, value: string): boolean {
	switch (format) {
		case "email":
			return /^[^\s@]+@[^\s@]+$/.test(value);
		case "uri":
			return URL.canParse(value);
		case "date":
			// A real day: Date reads 2024-02-30 as March the 1st.
			return DATE.test(value) && sameDay(value);
		case "date-time":
			return DATE_TIME.test(value) && sameDay(value.slice(0, 10));
	}
}

/** Whether `date`, written YYYY-MM-DD, names that day, rather than one Date rolls it over to. */
function sameDay(date: string): boolean {
	const day = new Date(`${date}T00:00:00Z`);
	return !Number.isNaN(day.getTime()) && day.toISOString().startsWith(date);
}
