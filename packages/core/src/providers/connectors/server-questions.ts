import type {
	QuestionAnswer,
	QuestionField,
	QuestionForm,
	QuestionRequest,
} from "@sugabots/contracts";
import { lengthSchema, valueMismatch } from "@sugabots/contracts";
import { Option, Schema } from "effect";

/**
 * A question an MCP server asks partway through one of its tools' calls (its
 * `elicitation/create` request), read into what a member is shown: the
 * server's message, and the form to fill in or the page to open. Both
 * protocol revisions ask the same way: 2025-11-25 as a request of its own,
 * 2026-07-28 inside the call's `input_required` result.
 */
export interface ServerQuestion {
	readonly message: string;
	readonly request: QuestionRequest;
}

/** What the server is told of its question: answered, turned down, or left unanswered. */
export type ServerAnswer = QuestionAnswer | { readonly action: "cancel" };

/** What the server is told of a question nobody can answer, or nobody did. */
export const NOBODY_ANSWERED: ServerAnswer = { action: "cancel" };

/*
 * A server is someone else's, so what it may ask is bounded: a question past
 * these limits is turned down, as one Sugabots can't show, rather than stored
 * and sent to the asker's screens.
 */
const MAX_MESSAGE_CHARACTERS = 2_000;
const MAX_FIELDS = 30;
const MAX_OPTIONS = 50;
const MAX_TEXT_CHARACTERS = 500;
const MAX_URL_CHARACTERS = 2_048;

const shortText = Schema.String.check(Schema.isMaxLength(MAX_TEXT_CHARACTERS));
const options = <S extends Schema.Top>(option: S) =>
	Schema.NonEmptyArray(option).check(Schema.isMaxLength(MAX_OPTIONS));

const titledOption = Schema.Struct({ const: shortText, title: shortText });

/** A form property as MCP allows it: a flat primitive, a single-select or a multi-select. */
const RawProperty = Schema.Struct({
	type: Schema.Literals(["string", "number", "integer", "boolean", "array"]),
	title: Schema.optional(shortText),
	description: Schema.optional(shortText),
	enum: Schema.optional(options(shortText)),
	/** The labels of `enum`'s values, in the 2025 revisions' form. */
	enumNames: Schema.optional(Schema.Array(shortText)),
	oneOf: Schema.optional(options(titledOption)),
	format: Schema.optional(Schema.String),
	minLength: Schema.optional(lengthSchema),
	maxLength: Schema.optional(lengthSchema),
	minimum: Schema.optional(Schema.Finite),
	maximum: Schema.optional(Schema.Finite),
	minItems: Schema.optional(lengthSchema),
	maxItems: Schema.optional(lengthSchema),
	items: Schema.optional(
		Schema.Struct({
			enum: Schema.optional(options(shortText)),
			anyOf: Schema.optional(options(titledOption)),
		}),
	),
	default: Schema.optional(Schema.Unknown),
});

type RawProperty = typeof RawProperty.Type;

const message = Schema.String.check(Schema.isMaxLength(MAX_MESSAGE_CHARACTERS));

const RawParams = Schema.Union([
	Schema.Struct({
		mode: Schema.Literal("url"),
		message,
		url: Schema.String.check(Schema.isMaxLength(MAX_URL_CHARACTERS)),
	}),
	Schema.Struct({
		mode: Schema.optional(Schema.Literal("form")),
		message,
		requestedSchema: Schema.Struct({
			type: Schema.Literal("object"),
			properties: Schema.Record(shortText, RawProperty),
			required: Schema.optional(Schema.Array(Schema.String)),
		}),
	}),
]);

const decodeParams = Schema.decodeUnknownOption(RawParams);

/**
 * The question `params` asks, or undefined for one Sugabots can't show: a
 * page that isn't a safe web address, a form with a property MCP doesn't
 * allow, or either past the limits above.
 */
export function readServerQuestion(params: unknown): ServerQuestion | undefined {
	const decoded = decodeParams(params);
	if (Option.isNone(decoded)) return undefined;
	const asked = decoded.value;
	if (asked.mode === "url") {
		const url = safePage(asked.url);
		return url ? { message: asked.message, request: { mode: "url", url } } : undefined;
	}
	const properties = Object.entries(asked.requestedSchema.properties);
	if (properties.length > MAX_FIELDS) return undefined;
	const required = new Set(asked.requestedSchema.required ?? []);
	const fields: QuestionForm["fields"][number][] = [];
	for (const [name, property] of properties) {
		// A name an answer can't carry as its own key, or show as a label.
		if (name === "" || name === "__proto__") return undefined;
		const field = readField(name, property);
		if (!field || !answerable(field)) return undefined;
		fields.push({ name, required: required.has(name), field: withFittingDefault(field) });
	}
	return { message: asked.message, request: { mode: "form", form: { fields } } };
}

/**
 * The page a member is sent to, as the browser will read it, so the address
 * shown is the one opened: only over HTTPS (or plain HTTP to this machine, for
 * a server being built), and never with a user name or password in it, which
 * can make one site's address read as another's.
 */
function safePage(url: string): string | undefined {
	if (!URL.canParse(url)) return undefined;
	const page = new URL(url);
	if (page.username || page.password) return undefined;
	const local = ["localhost", "127.0.0.1", "[::1]"].includes(page.hostname);
	const web = page.protocol === "https:" || (page.protocol === "http:" && local);
	// Capped again as the browser writes it, which can be far longer than what was sent.
	return web && page.href.length <= MAX_URL_CHARACTERS ? page.href : undefined;
}

/**
 * Whether `field` can be filled in at all: limits that agree with each other,
 * and options each meant once. One that can't is a form Sugabots can't show.
 */
function answerable(field: QuestionField): boolean {
	switch (field.kind) {
		case "text":
			return (field.minLength ?? 0) <= (field.maxLength ?? Number.POSITIVE_INFINITY);
		case "number":
			return (
				(field.minimum ?? Number.NEGATIVE_INFINITY) <= (field.maximum ?? Number.POSITIVE_INFINITY)
			);
		case "boolean":
			return true;
		case "choice":
			return distinct(field.options);
		case "choices":
			return (
				distinct(field.options) &&
				(field.minItems ?? 0) <=
					Math.min(field.maxItems ?? Number.POSITIVE_INFINITY, field.options.length)
			);
	}
}

function distinct(options: readonly { readonly value: string }[]): boolean {
	return new Set(options.map(({ value }) => value)).size === options.length;
}

/** `field` without a default its own limits refuse, which nobody could send as it stands. */
function withFittingDefault(field: QuestionField): QuestionField {
	if (field.default === undefined || !valueMismatch(field, field.default)) return field;
	const { default: _, ...rest } = field;
	return rest;
}

const TEXT_FORMATS = ["email", "uri", "date", "date-time"] as const;

function readField(name: string, property: RawProperty): QuestionField | undefined {
	const text = {
		label: property.title ?? name,
		...(property.description !== undefined && { description: property.description }),
	};
	switch (property.type) {
		case "string": {
			const options = property.oneOf
				? property.oneOf.map((option) => ({ value: option.const, label: option.title }))
				: property.enum?.map((value, index) => ({
						value,
						label: property.enumNames?.[index] ?? value,
					}));
			if (options && isNonEmpty(options)) {
				return {
					kind: "choice",
					...text,
					options,
					...(typeof property.default === "string" && { default: property.default }),
				};
			}
			const format = TEXT_FORMATS.find((known) => known === property.format);
			return {
				kind: "text",
				...text,
				...(format && { format }),
				...(property.minLength !== undefined && { minLength: property.minLength }),
				...(property.maxLength !== undefined && { maxLength: property.maxLength }),
				...(typeof property.default === "string" && { default: property.default }),
			};
		}
		case "number":
		case "integer":
			return {
				kind: "number",
				...text,
				integer: property.type === "integer",
				...(property.minimum !== undefined && { minimum: property.minimum }),
				...(property.maximum !== undefined && { maximum: property.maximum }),
				...(typeof property.default === "number" && { default: property.default }),
			};
		case "boolean":
			return {
				kind: "boolean",
				...text,
				...(typeof property.default === "boolean" && { default: property.default }),
			};
		case "array": {
			const options = property.items?.anyOf
				? property.items.anyOf.map((option) => ({ value: option.const, label: option.title }))
				: property.items?.enum?.map((value) => ({ value, label: value }));
			if (!options || !isNonEmpty(options)) return undefined;
			const defaults = Array.isArray(property.default)
				? property.default.filter((value): value is string => typeof value === "string")
				: undefined;
			return {
				kind: "choices",
				...text,
				options,
				...(property.minItems !== undefined && { minItems: property.minItems }),
				...(property.maxItems !== undefined && { maxItems: property.maxItems }),
				...(defaults && { default: defaults }),
			};
		}
	}
}

function isNonEmpty<T>(values: readonly T[]): values is readonly [T, ...T[]] {
	return values.length > 0;
}
