import colorNames from "color-name";
import { Schema } from "effect";

const tokenName = /^[a-z][a-z0-9-]{0,63}$/;
const tokenValue = Schema.String.check(Schema.isMaxLength(256));
const number = String.raw`(?:\d+(?:\.\d+)?|\.\d+)`;
const numberOrPercent = `${number}%?`;
const hue = `[+-]?${number}(?:deg|grad|rad|turn)?`;

function functionalColor(name: string, legacyComponents: string, first: string, rest: string) {
	const commas = `${legacyComponents}(?: *, *${numberOrPercent})?`;
	const spaces = `${first} +${rest} +${rest}(?: */ *${numberOrPercent})?`;
	return new RegExp(`^${name}a?\\( *(?:${commas}|${spaces}) *\\)$`, "i");
}

// Comma-separated RGB requires all three components to use the same unit.
const rgb = functionalColor(
	"rgb",
	`(?:${number}(?: *, *${number}){2}|${number}%(?: *, *${number}%){2})`,
	numberOrPercent,
	numberOrPercent,
);
const hsl = functionalColor("hsl", `${hue}(?: *, *${number}%){2}`, hue, `${number}%`);
const color = tokenValue.check(
	Schema.makeFilter(
		(value) =>
			Object.hasOwn(colorNames, value.toLowerCase()) ||
			value.toLowerCase() === "transparent" ||
			/^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.test(value) ||
			rgb.test(value) ||
			hsl.test(value),
		{ message: "Expected a hex, RGB, HSL or named color" },
	),
);
const length = tokenValue.check(Schema.isPattern(new RegExp(`^${number}(?:px|rem|em)$`)));
const family = `(?:[a-zA-Z][a-zA-Z0-9-]*(?: +[a-zA-Z][a-zA-Z0-9-]*)*|'[a-zA-Z0-9 -]+'|"[a-zA-Z0-9 -]+")`;
const fontStack = tokenValue.check(Schema.isPattern(new RegExp(`^${family}(?: *, *${family})*$`)));
const tokens = (value: typeof tokenValue) =>
	Schema.Record(Schema.String, value).check(
		Schema.isMaxProperties(128),
		Schema.makeFilter((record) => Object.keys(record).every((key) => tokenName.test(key)), {
			message: "Invalid token name",
		}),
	);

export const designSystemSchema = Schema.Struct({
	guidelines: Schema.String.check(Schema.isMaxLength(100_000)),
	tokens: Schema.Struct({
		colors: tokens(color),
		fonts: tokens(fontStack),
		fontSizes: Schema.optionalKey(tokens(length)),
		spacing: tokens(length),
		radii: tokens(length),
	}),
});

const designSystemTextSchema = Schema.fromJsonString(designSystemSchema);
const strict = { onExcessProperty: "error" } as const;
export const designSystemFromText = Schema.decodeSync(designSystemTextSchema, strict);
export const readDesignSystem = Schema.decodeEffect(designSystemTextSchema, strict);
