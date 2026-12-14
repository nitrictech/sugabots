import type {
	QuestionContent,
	QuestionField,
	QuestionForm,
	QuestionRequest,
} from "@sugabots/contracts";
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
export type ServerAnswer =
	| { readonly action: "accept"; readonly content?: QuestionContent }
	| { readonly action: "decline" }
	| { readonly action: "cancel" };

/** What the server is told of a question nobody can answer, or nobody did. */
export const NOBODY_ANSWERED: ServerAnswer = { action: "cancel" };

const titledOption = Schema.Struct({ const: Schema.String, title: Schema.String });

/** A form property as MCP allows it: a flat primitive, a single-select or a multi-select. */
const RawProperty = Schema.Struct({
	type: Schema.Literals(["string", "number", "integer", "boolean", "array"]),
	title: Schema.optional(Schema.String),
	description: Schema.optional(Schema.String),
	enum: Schema.optional(Schema.NonEmptyArray(Schema.String)),
	/** The labels of `enum`'s values, in the 2025 revisions' form. */
	enumNames: Schema.optional(Schema.Array(Schema.String)),
	oneOf: Schema.optional(Schema.NonEmptyArray(titledOption)),
	format: Schema.optional(Schema.String),
	minLength: Schema.optional(Schema.Int),
	maxLength: Schema.optional(Schema.Int),
	minimum: Schema.optional(Schema.Finite),
	maximum: Schema.optional(Schema.Finite),
	minItems: Schema.optional(Schema.Int),
	maxItems: Schema.optional(Schema.Int),
	items: Schema.optional(
		Schema.Struct({
			enum: Schema.optional(Schema.NonEmptyArray(Schema.String)),
			anyOf: Schema.optional(Schema.NonEmptyArray(titledOption)),
		}),
	),
	default: Schema.optional(Schema.Unknown),
});

type RawProperty = typeof RawProperty.Type;

const RawParams = Schema.Union([
	Schema.Struct({
		mode: Schema.Literal("url"),
		message: Schema.String,
		url: Schema.String,
	}),
	Schema.Struct({
		mode: Schema.optional(Schema.Literal("form")),
		message: Schema.String,
		requestedSchema: Schema.Struct({
			type: Schema.Literal("object"),
			properties: Schema.Record(Schema.String, RawProperty),
			required: Schema.optional(Schema.Array(Schema.String)),
		}),
	}),
]);

const decodeParams = Schema.decodeUnknownOption(RawParams);

/**
 * The question `params` asks, or undefined for one Sugabots can't show: a
 * page that isn't a web address, or a form with a property MCP doesn't allow.
 */
export function readServerQuestion(params: unknown): ServerQuestion | undefined {
	const decoded = decodeParams(params);
	if (Option.isNone(decoded)) return undefined;
	const asked = decoded.value;
	if ("url" in asked) {
		return isWebAddress(asked.url)
			? { message: asked.message, request: { mode: "url", url: asked.url } }
			: undefined;
	}
	const required = new Set(asked.requestedSchema.required ?? []);
	const fields: QuestionForm["fields"][number][] = [];
	for (const [name, property] of Object.entries(asked.requestedSchema.properties)) {
		const field = readField(name, property);
		if (!field) return undefined;
		fields.push({ name, required: required.has(name), field });
	}
	return { message: asked.message, request: { mode: "form", form: { fields } } };
}

/** The page a member is sent to opens only over the web, never as a script or a file. */
function isWebAddress(url: string): boolean {
	if (!URL.canParse(url)) return false;
	const { protocol } = new URL(url);
	return protocol === "https:" || protocol === "http:";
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
