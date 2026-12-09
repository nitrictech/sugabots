import { Option, Schema } from "effect";
import { type Node, parseTree } from "jsonc-parser";

export const propertyName = Schema.String.check(
	Schema.isMaxLength(64),
	Schema.isPattern(/^[a-zA-Z][\w-]*$/),
);
const label = Schema.String.check(Schema.isBetweenLength(1, 100));
export const propertyText = Schema.String.check(Schema.isMaxLength(2048));
const declaration = Schema.Union([
	Schema.Struct({ type: Schema.Literal("color"), label, default: Schema.String }),
	Schema.Struct({ type: Schema.Literal("text"), label, default: propertyText }),
	Schema.Struct({ type: Schema.Literal("boolean"), label, default: Schema.Boolean }),
	Schema.Struct({
		type: Schema.Literal("number"),
		label,
		min: Schema.Finite,
		max: Schema.Finite,
		step: Schema.Finite.check(Schema.isGreaterThan(0)),
		default: Schema.Finite,
	}),
	Schema.Struct({
		type: Schema.Literal("choice"),
		label,
		options: Schema.Array(label).check(Schema.isBetweenLength(1, 64)),
		default: Schema.String,
	}),
]);
export type Property = typeof declaration.Type;
export type PropertyValue = Property["default"];

/** Also embedded in the artboard runtime. Keep this function self-contained. */
export function acceptsPropertyValue(field: Property, value: unknown): boolean {
	switch (field.type) {
		case "boolean":
			return typeof value === "boolean";
		case "text":
			return typeof value === "string" && value.length <= 2048;
		case "color":
			return typeof value === "string" && /^#[\da-f]{6}$/i.test(value);
		case "choice":
			return (
				typeof value === "string" && Array.isArray(field.options) && field.options.includes(value)
			);
		case "number": {
			if (
				typeof value !== "number" ||
				!Number.isFinite(value) ||
				!Number.isFinite(field.min) ||
				!Number.isFinite(field.max) ||
				!Number.isFinite(field.step) ||
				!(value >= field.min && value <= field.max && field.step > 0)
			)
				return false;
			// Compare decimal units exactly, including fractional steps written in exponent notation.
			const decimal = (number: number) => {
				const [mantissa = "", exponent = "0"] = String(number).split("e");
				const [whole, fraction = ""] = mantissa.split(".");
				return { units: BigInt(whole + fraction), exponent: Number(exponent) - fraction.length };
			};
			const min = decimal(field.min),
				step = decimal(field.step),
				next = decimal(value);
			const exponent = Math.min(min.exponent, step.exponent, next.exponent);
			const units = (part: ReturnType<typeof decimal>) =>
				part.units * 10n ** BigInt(part.exponent - exponent);
			return (units(next) - units(min)) % units(step) === 0n;
		}
		default:
			return false;
	}
}

export const declarationsSchema = Schema.Record(Schema.String, declaration).check(
	Schema.makeFilter(
		(fields) =>
			Object.keys(fields).length <= 64 &&
			Object.entries(fields).every(
				([name, field]) =>
					Schema.is(propertyName)(name) && acceptsPropertyValue(field, field.default),
			),
	),
);
export type Declarations = typeof declarationsSchema.Type;

const decodeDeclarations = Schema.decodeUnknownOption(declarationsSchema, {
	onExcessProperty: "error",
});

/** Preserve token positions and refuse ambiguous duplicate keys at either declaration level. */
export function readDeclarations(source: string) {
	let fields: Declarations;
	let root: Node | undefined;
	try {
		const parsed = decodeDeclarations(JSON.parse(source));
		if (Option.isNone(parsed)) return;
		fields = parsed.value;
		root = parseTree(source);
	} catch {
		return;
	}
	if (root?.type !== "object") return;
	const defaults = new Map<string, Node>();
	for (const entry of root?.children ?? []) {
		const [key, field] = entry.children ?? [];
		if (!key || !field || defaults.has(key.value)) return;
		if (field.type !== "object") return;
		const names = new Set<string>();
		for (const member of field.children ?? []) {
			const [name, value] = member.children ?? [];
			if (!name || !value || names.has(name.value)) return;
			names.add(name.value);
			if (name.value === "default") defaults.set(key.value, value);
		}
		if (!defaults.has(key.value)) return;
	}
	return { fields, defaults };
}
