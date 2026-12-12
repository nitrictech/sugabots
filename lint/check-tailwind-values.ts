import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, relative, resolve } from "node:path";
import { parseSync, Visitor } from "oxc-parser";

const SOURCE_DIRECTORIES = ["packages/web/src", "packages/website/src"];
const PALETTE_COLOR =
	/^(?:accent|bg|border(?:-[trblxyse])?|caret|decoration|divide|drop-shadow|fill|from|inset-ring|inset-shadow|outline|placeholder|ring(?:-offset)?|shadow|stroke|text|to|via)-(?:black|white|(?:slate|gray|zinc|neutral|stone|mauve|olive|mist|taupe|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-(?:50|[1-9]00|950))$/;
const BRACKETED_PROPERTY = /^\[(?:--)?[a-z][\w-]*:/i;
const BRACKETED_VALUE = /^-?[a-z][\w-]*[-/]\[/i;

// Tailwind accepts any multiple of its spacing unit, such as `px-2.75`, `mt-13` or `leading-5.5`, but
// the design keeps to the steps of its default theme. The web package owns Tailwind.
const { spacing } = createRequire(new URL("../packages/web/package.json", import.meta.url))(
	"tailwindcss/defaultTheme",
) as { spacing: Record<string, string> };
const SPACING_STEPS = new Set(Object.keys(spacing));
const SPACING_UTILITY =
	/^-?(?:[pm][xytrblse]?|gap(?:-[xy])?|space-[xy]|inset(?:-[xy])?|top|right|bottom|left|start|end|(?:min-|max-)?[wh]|size|translate-[xy]|scroll-[mp][xytrblse]?|basis|indent|leading)-(\d+(?:\.\d+)?)$/;

// In an inline style, a fixed length in one of these has a utility to use instead.
const STYLE_LENGTH_PROPERTIES = new Set([
	"width",
	"height",
	"minWidth",
	"maxWidth",
	"minHeight",
	"maxHeight",
	"top",
	"right",
	"bottom",
	"left",
	"inset",
	"gap",
	"rowGap",
	"columnGap",
	"padding",
	"paddingTop",
	"paddingRight",
	"paddingBottom",
	"paddingLeft",
	"paddingInline",
	"paddingBlock",
	"margin",
	"marginTop",
	"marginRight",
	"marginBottom",
	"marginLeft",
	"marginInline",
	"marginBlock",
	"fontSize",
	"borderRadius",
	"borderWidth",
]);
const FIXED_LENGTH = /^-?(?:\d+|\d*\.\d+)(?:px|rem)$/;

// shadcn's components, as its CLI installs them. They stay as upstream writes them, bracketed
// values and tw-animate-css classes included, so the CLI can install them again. Where one
// differs from upstream, a comment at the change says what to restore after installing it again.
const shadcn = JSON.parse(readFileSync(new URL("./shadcn.json", import.meta.url), "utf8"));
const SHADCN_COMPONENTS = new Set(
	Object.keys(shadcn).map((name) => `packages/web/src/ui/primitives/${name}.tsx`),
);

// Outside shadcn's components, only the website uses tw-animate-css.
const WEB_SOURCE = "packages/web/src/";
const SHADCN_EXAMPLES = "packages/web/src/ui/primitives/examples/";
const PLUGIN_ANIMATION =
	/^(?:animate-(?:in|out)|(?:fade|zoom|spin)-(?:in|out)(?:-.+)?|slide-(?:in-from|out-to)-.+)$/;

// Product colors are limited to the exact classes and screens that use them.
const suggestionText = ["text-blue-700", "dark:text-blue-400"];
const ALLOWED_COLORS: Readonly<Record<string, ReadonlySet<string>>> = {
	"packages/web/src/screens/ChatMessages.tsx": new Set([
		"bg-indigo-600",
		"text-white",
		...[
			"pink",
			"blue",
			"emerald",
			"amber",
			"violet",
			"red",
			"cyan",
			"lime",
			"orange",
			"fuchsia",
		].flatMap((color) => [`text-${color}-700`, `dark:text-${color}-400`]),
	]),
	"packages/web/src/screens/FileChatSuggestions.tsx": new Set(suggestionText),
	"packages/web/src/screens/floating-menu.stories.tsx": new Set(suggestionText),
	"packages/web/src/screens/LiveDocumentBlocks.tsx": new Set(suggestionText),
	"packages/web/src/screens/live-editor.tsx": new Set(suggestionText),
	"packages/web/src/screens/live-editor-overlays.tsx": new Set([
		...suggestionText,
		"bg-blue-700/15",
		"dark:bg-blue-400/15",
		"bg-blue-700",
		"dark:bg-blue-400",
	]),
	"packages/web/src/screens/SlideStrip.tsx": new Set([
		...suggestionText,
		"outline-blue-700",
		"dark:outline-blue-400",
		"ring-blue-700/40",
		"dark:ring-blue-400/40",
	]),
	"packages/web/src/screens/SettingsLayout.tsx": new Set(["bg-black/10"]),
	"packages/web/src/screens/SidePanel.tsx": new Set(["bg-black/10"]),
	"packages/web/src/screens/MessageFiles.tsx": new Set(["max-md:bg-black"]),
	"packages/web/src/screens/DeckPresent.tsx": new Set(["bg-black"]),
	"packages/web/src/shell/SidebarProject.tsx": new Set(["text-black/80"]),
	"packages/website/src/landing/demo-video.tsx": new Set(["bg-black"]),
	"packages/website/src/docs/components/code-block.tsx": new Set([
		"bg-rose-400",
		"bg-yellow-400",
		"bg-green-400",
	]),
	"packages/website/src/components/accent.ts": new Set(
		["emerald", "sky", "orange", "pink", "purple"].flatMap((color) => [
			`text-${color}-600`,
			`dark:text-${color}-400`,
		]),
	),
};

export function parseUtility(token: string): string | undefined {
	let brackets = 0;
	let parentheses = 0;
	let start = 0;
	let quote: string | undefined;
	for (let index = 0; index < token.length; index++) {
		const character = token[index];
		if (character === "\\") {
			index++;
			continue;
		}
		if (quote) {
			if (character === quote) quote = undefined;
			continue;
		}
		if ((brackets > 0 || parentheses > 0) && (character === "'" || character === '"')) {
			quote = character;
			continue;
		}
		if (character === "[") brackets++;
		if (character === "]") brackets--;
		if (character === "(") parentheses++;
		if (character === ")") parentheses--;
		if (brackets < 0 || parentheses < 0) return undefined;
		if (character === ":" && brackets === 0 && parentheses === 0) start = index + 1;
	}
	if (brackets !== 0 || parentheses !== 0) return undefined;
	return token.slice(start).replace(/^!|!$/g, "");
}

/**
 * tailwindValueViolations lists fixed class values, spacing off the default theme's steps
 * and unavailable animation utilities in static class text, and fixed lengths in inline
 * styles.
 */
export function tailwindValueViolations(file: string, source: string) {
	const found: { token: string; line: number }[] = [];
	const allowedColors = Object.hasOwn(ALLOWED_COLORS, file) ? ALLOWED_COLORS[file] : undefined;
	const lineAt = (offset: number) => source.slice(0, offset).split("\n").length;
	const check = (literal: string, offset: number) => {
		for (const token of literal.split(/\s+/)) {
			const utility = parseUtility(token);
			if (!utility) continue;
			const color = utility.split("/", 1)[0] ?? "";
			const spacingStep = SPACING_UTILITY.exec(utility)?.[1];
			if (
				(spacingStep !== undefined && !SPACING_STEPS.has(spacingStep)) ||
				(file.startsWith(WEB_SOURCE) && PLUGIN_ANIMATION.test(utility)) ||
				BRACKETED_PROPERTY.test(utility) ||
				BRACKETED_VALUE.test(utility) ||
				(PALETTE_COLOR.test(color) && !allowedColors?.has(token))
			) {
				found.push({ token, line: lineAt(offset) });
			}
		}
	};
	new Visitor({
		JSXAttribute(node) {
			if (node.name.type !== "JSXIdentifier" || node.name.name !== "style") return;
			if (node.value?.type !== "JSXExpressionContainer") return;
			const style = node.value.expression;
			if (style.type !== "ObjectExpression") return;
			for (const property of style.properties) {
				if (property.type !== "Property" || property.key.type !== "Identifier") continue;
				if (!STYLE_LENGTH_PROPERTIES.has(property.key.name)) continue;
				const value = property.value;
				if (value.type !== "Literal") continue;
				const fixed =
					typeof value.value === "number" ||
					(typeof value.value === "string" && FIXED_LENGTH.test(value.value));
				if (fixed) {
					found.push({
						token: `style ${property.key.name}: ${String(value.value)}`,
						line: lineAt(property.start),
					});
				}
			}
		},
		Literal(node) {
			if (typeof node.value === "string") check(node.value, node.start);
		},
		TemplateLiteral(node) {
			for (const [index, part] of node.quasis.entries()) {
				const text = part.value.cooked;
				if (text === null || text === undefined) continue;
				// The pieces touching an interpolation are incomplete class tokens.
				const start = index === 0 ? text : text.replace(/^\S+/, "");
				check(part.tail ? start : start.replace(/\S+$/, ""), part.start);
			}
		},
	}).visit(parseSync(file, source).program);
	return found;
}

if (import.meta.main) {
	const root = resolve(import.meta.dirname, "..");
	for (const directory of SOURCE_DIRECTORIES) {
		const entries = readdirSync(join(root, directory), { recursive: true, withFileTypes: true });
		for (const entry of entries) {
			if (!entry.isFile() || !/\.tsx?$/.test(entry.name)) continue;
			const path = join(entry.parentPath, entry.name);
			const file = relative(root, path).replaceAll("\\", "/");
			// shadcn's own docs examples, written word for word by packages/web/scripts/shadcn-examples.ts.
			if (SHADCN_COMPONENTS.has(file) || file.startsWith(SHADCN_EXAMPLES)) continue;
			for (const { token, line } of tailwindValueViolations(file, readFileSync(path, "utf8"))) {
				console.error(
					`${file}:${line}  ${token}  Use a defined Tailwind utility or a named CSS token.`,
				);
				process.exitCode = 1;
			}
		}
	}
}
