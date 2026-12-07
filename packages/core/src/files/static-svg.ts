import { MAX_FILE_IMAGE_BYTES } from "@sugabots/contracts";
import { SaxesParser, type SaxesTagNS } from "saxes";

declare const rewrittenAsStaticSvg: unique symbol;
/** UTF-8 bytes of the static SVG produced by rewriteAsStaticSvg. */
export type StaticSvg = Uint8Array & { readonly [rewrittenAsStaticSvg]: true };

/**
 * rewriteAsStaticSvg writes a new SVG from the allowed elements and attributes
 * in `bytes`. It keeps styles and presentation attributes after checking their
 * CSS, and hrefs that point inside the SVG. It copies values such as path data
 * and coordinates without checking their syntax. It escapes text and attribute
 * values when writing the XML.
 *
 * It leaves out scripts, event handlers, external hrefs, comments, editor
 * metadata and unrecognized attributes. It returns `undefined` to refuse
 * the whole SVG for malformed UTF-8 or XML, a root other than SVG, or a
 * document type with an internal subset. It also refuses unsupported drawing
 * elements or CSS, including animation, embedded HTML or pictures, and
 * external paints or fonts.
 * Cyclic references, excessive nesting or element counts, and output larger
 * than `MAX_FILE_IMAGE_BYTES` also cause refusal.
 */
export function rewriteAsStaticSvg(bytes: Uint8Array): StaticSvg | undefined {
	const root = parsedSvg(bytes);
	if (!root || !fitsDrawingLimits(root)) return undefined;
	const rewritten = new TextEncoder().encode(serializedSvg(root));
	return rewritten.byteLength > MAX_FILE_IMAGE_BYTES ? undefined : (rewritten as StaticSvg);
}

/**
 * The most elements an SVG takes to draw, counting each `<use>` as the
 * elements it draws again, so that a few references to references can't
 * make a browser or a renderer draw millions. Detailed artwork takes tens of
 * thousands.
 */
const MAX_DRAWN_ELEMENTS = 100_000;

/** How deeply elements may nest, and `<use>` refer through others, far deeper than artwork groups them. */
const MAX_NESTING = 128;

const SVG_NAMESPACE = "http://www.w3.org/2000/svg";
const XLINK_NAMESPACE = "http://www.w3.org/1999/xlink";
const XML_NAMESPACE = "http://www.w3.org/XML/1998/namespace";

/** An allowed element with the attributes and children to write into the static SVG. */
interface KeptElement {
	readonly name: string;
	readonly attributes: readonly (readonly [name: string, value: string])[];
	readonly children: (KeptElement | string)[];
}

/** Thrown while parsing or counting to stop at the first thing that can't be kept. */
// biome-ignore lint/plugin/errors-implement-domain-error: A signal this module throws and catches itself, which never leaves it.
class SvgRefused extends Error {}

const refuse = (): never => {
	throw new SvgRefused();
};

/** Returns the kept root and its children, or `undefined` to refuse the whole SVG. */
function parsedSvg(bytes: Uint8Array): KeptElement | undefined {
	let text: string;
	try {
		text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
	} catch {
		return undefined;
	}
	const parser = new SaxesParser({
		xmlns: true,
		position: false,
		// A browser reads any SVG as XML 1.0, in which more characters are forbidden.
		defaultXMLVersion: "1.0",
		forceXMLVersion: true,
		// SVGs copied out of a web page often leave these out, which a browser needs to draw
		// one opened as an image; written again, it declares them.
		additionalNamespaces: { "": SVG_NAMESPACE, xlink: XLINK_NAMESPACE },
	});
	let root: KeptElement | undefined;
	let keptCount = 0;
	// Each element open where the parser is, or `undefined` for one left out, with all it holds.
	const open: (KeptElement | undefined)[] = [];
	parser.on("error", refuse);
	parser.on("xmldecl", ({ encoding }) => {
		if (encoding !== undefined && !/^utf-?8$/i.test(encoding)) refuse();
	});
	// A document type declaring entities could expand a few bytes into millions, or change
	// what the SVG says by definitions no browser reads; one naming the SVG's alone says nothing.
	parser.on("doctype", (doctype) => {
		if (doctype.includes("[")) refuse();
	});
	parser.on("opentag", (tag) => {
		if (open.length === MAX_NESTING) refuse();
		if (!root) {
			root = keptElement(tag);
			if (root?.name !== "svg") refuse();
			open.push(root);
			return;
		}
		const parent = open.at(-1);
		if (!parent) {
			open.push(undefined);
			return;
		}
		if (parent.name === "style") refuse();
		const element = keptElement(tag);
		if (element) {
			keptCount += 1;
			if (keptCount > MAX_DRAWN_ELEMENTS) refuse();
			parent.children.push(element);
		}
		open.push(element);
	});
	parser.on("closetag", () => {
		const element = open.pop();
		if (element?.name !== "style") return;
		const stylesheet = staticStylesheet(element.children.join(""));
		element.children.splice(0, element.children.length, stylesheet ?? refuse());
	});
	const addText = (content: string) => open.at(-1)?.children.push(content);
	parser.on("text", addText);
	parser.on("cdata", addText);
	try {
		parser.write(text).close();
	} catch (error) {
		if (error instanceof SvgRefused) return undefined;
		throw error;
	}
	return root;
}

/**
 * keptElement returns the element to write, or `undefined` to leave out an
 * undrawn element and its children. An unsupported SVG drawing element
 * refuses the whole SVG.
 */
function keptElement(tag: SaxesTagNS): KeptElement | undefined {
	if (tag.uri !== SVG_NAMESPACE || UNDRAWN_ELEMENTS.has(tag.local)) return undefined;
	if (!KEPT_ELEMENTS.has(tag.local)) return refuse();
	return { name: tag.local, attributes: keptAttributes(tag), children: [] };
}

/**
 * The attributes of `tag` kept, by the names they are written with. Leaves
 * out those an image doesn't draw by, and a reference to anything outside
 * the SVG, which an image never loads. Refuses CSS that would load or run
 * something, or that isn't of the forms `isStaticCssValue` reads.
 */
function keptAttributes(tag: SaxesTagNS): (readonly [string, string])[] {
	const kept: (readonly [string, string])[] = [];
	for (const { uri, local, value } of Object.values(tag.attributes)) {
		const name = keptAttributeName(uri, local);
		if (name === undefined) continue;
		if (name === "href" || name === "xlink:href") {
			// Only a reference to an element of the SVG itself, which loads nothing.
			if (value.trim().startsWith("#")) kept.push([name, value.trim()]);
		} else if (name === "style") {
			kept.push([name, staticDeclarations(value) ?? refuse()]);
		} else if (PRESENTATION_ATTRIBUTES.has(name)) {
			kept.push([name, isStaticCssValue(value) ? value : refuse()]);
		} else {
			kept.push([name, value]);
		}
	}
	return kept;
}

/** Returns the attribute's output name, or `undefined` to leave just this attribute out. */
function keptAttributeName(uri: string, local: string): string | undefined {
	if (uri === "")
		return local === "href" ||
			local === "style" ||
			local.startsWith("data-") ||
			local.startsWith("aria-") ||
			PRESENTATION_ATTRIBUTES.has(local) ||
			ATTRIBUTES_WITH_UNCHECKED_VALUES.has(local)
			? local
			: undefined;
	if (uri === XLINK_NAMESPACE && local === "href") return "xlink:href";
	if (uri === XML_NAMESPACE && (local === "space" || local === "lang")) return `xml:${local}`;
	return undefined;
}

/**
 * fitsDrawingLimits reports whether the drawing fits the element and nesting
 * limits when each use is counted, and has no cyclic references. `depth`
 * bounds the recursion. `levels` is the cached height of a subtree, checked
 * against `MAX_NESTING` at each place that includes it.
 */
function fitsDrawingLimits(root: KeptElement): boolean {
	const byId = new Map<string, KeptElement>();
	for (const element of elementsIn(root)) {
		const id = element.attributes.find(([name]) => name === "id")?.[1];
		// A browser finds the first element with an id.
		if (id !== undefined && !byId.has(id)) byId.set(id, element);
	}
	type Drawing = { elements: number; levels: number };
	const counted = new Map<KeptElement, Drawing>();
	const counting = new Set<KeptElement>();
	const count = (element: KeptElement, depth: number): Drawing => {
		const known = counted.get(element);
		if (known !== undefined) return known;
		if (counting.has(element) || depth >= MAX_NESTING) return refuse();
		counting.add(element);
		const drawing = { elements: 1, levels: 1 };
		const include = (child: KeptElement) => {
			const nested = count(child, depth + 1);
			drawing.elements += nested.elements;
			drawing.levels = Math.max(drawing.levels, nested.levels + 1);
			if (drawing.elements > MAX_DRAWN_ELEMENTS || drawing.levels > MAX_NESTING) refuse();
		};
		for (const child of element.children) if (typeof child !== "string") include(child);
		const used = element.name === "use" ? byId.get(referencedId(element)) : undefined;
		if (used) include(used);
		counting.delete(element);
		counted.set(element, drawing);
		return drawing;
	};
	try {
		count(root, 0);
		return true;
	} catch (error) {
		if (error instanceof SvgRefused) return false;
		throw error;
	}
}

/** The id of the element `element` refers to, by `href` before `xlink:href`, as a browser reads them. */
function referencedId(element: KeptElement): string {
	const reference = (name: string) =>
		element.attributes.find(([attribute]) => attribute === name)?.[1];
	const fragment = (reference("href") ?? reference("xlink:href") ?? "").slice(1);
	try {
		return decodeURIComponent(fragment.replace(/[\t\n\r]/g, ""));
	} catch {
		return refuse();
	}
}

/** `root` and its descendants in document order, which SVG uses to resolve ids. */
function* elementsIn(root: KeptElement): Generator<KeptElement> {
	yield root;
	for (const child of root.children) if (typeof child !== "string") yield* elementsIn(child);
}

/** The SVG written from `root`, declaring the namespaces its elements and attributes are in. */
function serializedSvg(root: KeptElement): string {
	const usesXlink = elementsIn(root).some((element) =>
		element.attributes.some(([name]) => name.startsWith("xlink:")),
	);
	const declarations = usesXlink
		? ` xmlns="${SVG_NAMESPACE}" xmlns:xlink="${XLINK_NAMESPACE}"`
		: ` xmlns="${SVG_NAMESPACE}"`;
	return serializedElement(root, declarations);
}

function serializedElement(element: KeptElement, declarations = ""): string {
	const attributes = element.attributes
		.map(([name, value]) => ` ${name}="${escaped(value, ATTRIBUTE_ESCAPES)}"`)
		.join("");
	const start = `<${element.name}${declarations}${attributes}`;
	if (!element.children.length) return `${start}/>`;
	const children = element.children
		.map((child) =>
			typeof child === "string" ? escaped(child, TEXT_ESCAPES) : serializedElement(child),
		)
		.join("");
	return `${start}>${children}</${element.name}>`;
}

/**
 * What can't be written as itself in text and in an attribute. A parser
 * turns a carriage return in text, and any line break or tab in an
 * attribute, into another character, so those are written as references.
 */
const TEXT_ESCAPES = /[&<>\r]/g;
const ATTRIBUTE_ESCAPES = /[&<>"\t\n\r]/g;

const ENTITIES: Readonly<Record<string, string>> = {
	"&": "&amp;",
	"<": "&lt;",
	">": "&gt;",
	'"': "&quot;",
};

function escaped(text: string, characters: RegExp): string {
	return text.replace(
		characters,
		(character) => ENTITIES[character] ?? `&#${character.charCodeAt(0)};`,
	);
}

/**
 * staticStylesheet writes the allowed selectors and declarations in `css`.
 * An at-rule or other unsupported CSS returns `undefined`, refusing the whole SVG.
 */
function staticStylesheet(css: string): string | undefined {
	const text = withoutCssComments(css);
	if (text === undefined) return undefined;
	// Sticky, so a stylesheet with no rule to find is read once, not again from every character.
	const rule = /([^{}]*)\{([^{}]*)\}/y;
	const rules: string[] = [];
	let end = 0;
	for (let match = rule.exec(text); match; match = rule.exec(text)) {
		end = rule.lastIndex;
		const selectors = (match[1] ?? "").trim();
		const declarations = staticDeclarations(match[2] ?? "");
		if (!CSS_SELECTORS.test(selectors) || declarations === undefined) return undefined;
		rules.push(`${selectors}{${declarations}}`);
	}
	return text.slice(end).trim() ? undefined : rules.join("");
}

/**
 * staticDeclarations writes the allowed properties and values in `block`.
 * An unsupported declaration, including a custom property or `var()`,
 * returns `undefined`, refusing the whole SVG.
 */
function staticDeclarations(block: string): string | undefined {
	const text = withoutCssComments(block);
	if (text === undefined) return undefined;
	const kept: string[] = [];
	for (const declaration of text.split(";")) {
		if (!declaration.trim()) continue;
		const colon = declaration.indexOf(":");
		const property = declaration.slice(0, colon).trim().toLowerCase();
		const value = declaration.slice(colon + 1).trim();
		if (colon === -1 || !CSS_PROPERTY.test(property) || !isStaticCssValue(value)) return undefined;
		kept.push(`${property}:${value}`);
	}
	return kept.join(";");
}

/** Replaces CSS comments with spaces. An unclosed comment returns `undefined`, refusing the whole SVG. */
function withoutCssComments(css: string): string | undefined {
	let text = "";
	let at = 0;
	for (let start = css.indexOf("/*"); start !== -1; start = css.indexOf("/*", at)) {
		const end = css.indexOf("*/", start + 2);
		if (end === -1) return undefined;
		text += `${css.slice(at, start)} `;
		at = end + 2;
	}
	return text + css.slice(at);
}

/**
 * Whether `value` is CSS that draws without loading or running anything: words,
 * numbers, colours and quoted strings, with no escapes, functions only of
 * `CSS_FUNCTIONS`, and `url()` only for an element of the SVG itself, as
 * `url(#gradient)`. Paints, masks, filters and markers from other files are
 * refused rather than left out, as an image draws one it can't load as
 * nothing, not as the colour it would have without it.
 */
function isStaticCssValue(value: string): boolean {
	let depth = 0;
	for (let at = 0; at < value.length; ) {
		CSS_VALUE_TOKEN.lastIndex = at;
		const match = CSS_VALUE_TOKEN.exec(value);
		if (!match) return false;
		at = CSS_VALUE_TOKEN.lastIndex;
		const [token, functionName] = match;
		if (functionName !== undefined) {
			if (!CSS_FUNCTIONS.has(functionName.toLowerCase())) return false;
			depth += 1;
		} else if (token === ")") {
			depth -= 1;
			if (depth < 0) return false;
		}
	}
	return depth === 0;
}

/**
 * One token of a CSS value: space; a string; `url()` of an element of the
 * SVG; a function's name and opening parenthesis; a closing one; or a run of
 * the characters words, numbers, colours, units and operators are made of.
 * A backslash, which CSS reads as an escape that could spell any of these
 * as another, is none.
 */
const CSS_VALUE_TOKEN =
	/\s+|"[^"\\\n]*"|'[^'\\\n]*'|url\(\s*(?:#[^\s"'()\\]*|"#[^"\\\n]*"|'#[^'\\\n]*')\s*\)|(-?[a-z][a-z0-9-]*)\(|\)|[\w#.%,/+*!\u0080-\uffff-]+/iy;

/** The CSS functions that draw with what they are given alone: colours, transforms, filters, timing and arithmetic. */
const CSS_FUNCTIONS = new Set([
	"rgb",
	"rgba",
	"hsl",
	"hsla",
	"hwb",
	"lab",
	"lch",
	"oklab",
	"oklch",
	"color",
	"color-mix",
	"matrix",
	"matrix3d",
	"translate",
	"translatex",
	"translatey",
	"translatez",
	"translate3d",
	"scale",
	"scalex",
	"scaley",
	"scalez",
	"scale3d",
	"rotate",
	"rotatex",
	"rotatey",
	"rotatez",
	"rotate3d",
	"skew",
	"skewx",
	"skewy",
	"perspective",
	"blur",
	"brightness",
	"contrast",
	"drop-shadow",
	"grayscale",
	"hue-rotate",
	"invert",
	"opacity",
	"saturate",
	"sepia",
	"cubic-bezier",
	"steps",
	"calc",
	"min",
	"max",
	"clamp",
]);

/** A property, which may have a vendor's prefix, as Inkscape's `-inkscape-font-specification` does. */
const CSS_PROPERTY = /^-?[a-z][a-z0-9-]*$/;

/** Selectors of elements, classes, ids, attributes and pseudo-classes, with no at-rule, escape or markup. */
const CSS_SELECTORS = /^[\w\s.#*,>+~:()[\]="'|^$\u0080-\uffff-]+$/;

/** The SVG elements an image draws, or that hold what it draws with, which a static SVG keeps. */
const KEPT_ELEMENTS: ReadonlySet<string> = new Set([
	"svg",
	"g",
	"defs",
	"symbol",
	"use",
	"switch",
	// A link draws what it holds; its address, to another file, is left out.
	"a",
	"path",
	"rect",
	"circle",
	"ellipse",
	"line",
	"polyline",
	"polygon",
	"text",
	"tspan",
	"textPath",
	"linearGradient",
	"radialGradient",
	"stop",
	"pattern",
	"clipPath",
	"mask",
	"marker",
	"filter",
	"feBlend",
	"feColorMatrix",
	"feComponentTransfer",
	"feComposite",
	"feConvolveMatrix",
	"feDiffuseLighting",
	"feDisplacementMap",
	"feDistantLight",
	"feDropShadow",
	"feFlood",
	"feFuncA",
	"feFuncB",
	"feFuncG",
	"feFuncR",
	"feGaussianBlur",
	"feMerge",
	"feMergeNode",
	"feMorphology",
	"feOffset",
	"fePointLight",
	"feSpecularLighting",
	"feSpotLight",
	"feTile",
	"feTurbulence",
	"title",
	"desc",
	"style",
]);

/** The SVG elements an image never draws, which are left out with all they hold. */
const UNDRAWN_ELEMENTS: ReadonlySet<string> = new Set(["script", "metadata", "view", "cursor"]);

/** The attributes that are CSS properties too, whose values are checked as CSS. */
const PRESENTATION_ATTRIBUTES: ReadonlySet<string> = new Set([
	"alignment-baseline",
	"baseline-shift",
	"clip",
	"clip-path",
	"clip-rule",
	"color",
	"color-interpolation",
	"color-interpolation-filters",
	"color-rendering",
	"direction",
	"display",
	"dominant-baseline",
	"enable-background",
	"fill",
	"fill-opacity",
	"fill-rule",
	"filter",
	"flood-color",
	"flood-opacity",
	"font",
	"font-family",
	"font-size",
	"font-size-adjust",
	"font-stretch",
	"font-style",
	"font-variant",
	"font-weight",
	"glyph-orientation-horizontal",
	"glyph-orientation-vertical",
	"image-rendering",
	"isolation",
	"kerning",
	"letter-spacing",
	"lighting-color",
	"marker",
	"marker-end",
	"marker-mid",
	"marker-start",
	"mask",
	"mask-type",
	"mix-blend-mode",
	"opacity",
	"overflow",
	"paint-order",
	"shape-rendering",
	"stop-color",
	"stop-opacity",
	"stroke",
	"stroke-dasharray",
	"stroke-dashoffset",
	"stroke-linecap",
	"stroke-linejoin",
	"stroke-miterlimit",
	"stroke-opacity",
	"stroke-width",
	"text-anchor",
	"text-decoration",
	"text-overflow",
	"text-rendering",
	"transform-box",
	"transform-origin",
	"unicode-bidi",
	"vector-effect",
	"visibility",
	"white-space",
	"word-spacing",
	"writing-mode",
]);

/**
 * The other attributes an image draws by: identity, geometry, gradients',
 * patterns', markers', masks' and filters' settings, text layout and
 * conditions. None of them is read as an address or as CSS, so they are
 * kept as they are.
 */
const ATTRIBUTES_WITH_UNCHECKED_VALUES: ReadonlySet<string> = new Set([
	"id",
	"class",
	"lang",
	"x",
	"y",
	"x1",
	"y1",
	"x2",
	"y2",
	"cx",
	"cy",
	"r",
	"rx",
	"ry",
	"fx",
	"fy",
	"fr",
	"width",
	"height",
	"d",
	"points",
	"pathLength",
	"viewBox",
	"preserveAspectRatio",
	"transform",
	"gradientTransform",
	"gradientUnits",
	"spreadMethod",
	"patternTransform",
	"patternUnits",
	"patternContentUnits",
	"offset",
	"clipPathUnits",
	"maskUnits",
	"maskContentUnits",
	"filterUnits",
	"primitiveUnits",
	"filterRes",
	"markerUnits",
	"markerWidth",
	"markerHeight",
	"refX",
	"refY",
	"orient",
	"dx",
	"dy",
	"rotate",
	"textLength",
	"lengthAdjust",
	"startOffset",
	"method",
	"spacing",
	"side",
	"path",
	"in",
	"in2",
	"result",
	"stdDeviation",
	"edgeMode",
	"values",
	"type",
	"tableValues",
	"slope",
	"intercept",
	"amplitude",
	"exponent",
	"k1",
	"k2",
	"k3",
	"k4",
	"operator",
	"mode",
	"radius",
	"scale",
	"xChannelSelector",
	"yChannelSelector",
	"kernelMatrix",
	"kernelUnitLength",
	"order",
	"divisor",
	"bias",
	"targetX",
	"targetY",
	"preserveAlpha",
	"surfaceScale",
	"diffuseConstant",
	"specularConstant",
	"specularExponent",
	"azimuth",
	"elevation",
	"z",
	"pointsAtX",
	"pointsAtY",
	"pointsAtZ",
	"limitingConeAngle",
	"baseFrequency",
	"numOctaves",
	"seed",
	"stitchTiles",
	"systemLanguage",
	"requiredFeatures",
	"requiredExtensions",
	"media",
]);
