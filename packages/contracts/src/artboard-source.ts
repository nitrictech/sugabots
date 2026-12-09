import { decodeHTMLStrict } from "entities";
import { parse, type DefaultTreeAdapterTypes as Tree } from "parse5";
import { type Declarations, readDeclarations } from "./artboard-properties.ts";

export interface Span {
	start: number;
	end: number;
}
interface SourceAttribute extends Span {
	value: string;
	valueSpan: Span | null;
	quote: string;
}
export interface ArtboardLayer {
	properties?: Declarations;
	id: number;
	parent: number | null;
	tag: string;
	label: string;
	template: number | null;
	conditionalTemplate: number | null;
	textEditable: boolean;
	styleEditable: boolean;
}

export interface SourceElement extends ArtboardLayer {
	propertyDefaults?: ReadonlyMap<string, { offset: number; length: number }>;
	startTag: Span;
	endTag?: Span;
	outer: Span;
	afterName: number;
	attributes: Map<string, SourceAttribute>;
	text: string;
}

const voidTags = new Set(
	"area base br col embed hr img input link meta param source track wbr".split(" "),
);
const noText = new Set([
	...voidTags,
	..."script style textarea title template iframe noscript plaintext xmp noembed noframes".split(
		" ",
	),
]);
const optionalEnd = new Set(
	"li dt dd p rt rp optgroup option colgroup thead tbody tfoot tr td th".split(" "),
);

/** Offsets address the original JS string, including a leading BOM consumed by a browser. */
export function indexArtboard(html: string) {
	const bom = Number(html.startsWith("\uFEFF"));
	let malformed = false;
	const document = parse(html.slice(bom), {
		sourceCodeLocationInfo: true,
		onParseError(error) {
			if (error.code !== "missing-doctype") malformed = true;
		},
	});
	const span = (location: { startOffset: number; endOffset: number }): Span => ({
		start: location.startOffset + bom,
		end: location.endOffset + bom,
	});
	// parse5 silently discards some tags and moves foster-parented table content.
	const markup: Span[] = [];
	let lastStart = -1;
	const elements = new Map<number, SourceElement>();
	const names = new Set<string>();
	const layers: ArtboardLayer[] = [];
	let foundProperties = false;
	type Visit = {
		node: Tree.ChildNode;
		body: boolean;
		parent: number | null;
		template: number | null;
		conditionalTemplate: number | null;
	};
	const stack: Visit[] = document.childNodes.toReversed().map((node) => ({
		node,
		body: false,
		parent: null,
		template: null,
		conditionalTemplate: null,
	}));
	while (stack.length) {
		const visit = stack.pop();
		if (!visit) continue;
		const at = visit.node.sourceCodeLocation;
		if (at) {
			if (at.startOffset < lastStart) malformed = true;
			lastStart = at.startOffset;
		}
		if (!("tagName" in visit.node)) {
			if (at && !("value" in visit.node)) markup.push(span(at));
			continue;
		}
		const { node } = visit;
		let { parent, template, conditionalTemplate } = visit;
		const tag = node.tagName;
		const location = node.sourceCodeLocation;
		if (location?.startTag) {
			markup.push(span(location.startTag));
			if (location.endTag) markup.push(span(location.endTag));
			if (noText.has(tag) && !voidTags.has(tag) && tag !== "template") markup.push(span(location));
		}
		const attributes = new Map<string, SourceAttribute>();
		for (const attr of node.attrs) {
			const name = (attr.prefix ? `${attr.prefix}:` : "") + attr.name;
			names.add(name.toLowerCase());
			const at = location?.attrs?.[name.toLowerCase()];
			if (!at) continue;
			const range = span(at);
			const prefix = /^[^=]+=[\t\n\f\r ]*(["']?)/.exec(html.slice(range.start, range.end));
			const quote = prefix?.[1] ?? "";
			const valueSpan = prefix
				? { start: range.start + prefix[0].length, end: range.end - quote.length }
				: null;
			attributes.set(name, { ...range, value: attr.value, quote, valueSpan });
		}
		const propertyBlock =
			!foundProperties &&
			template === null &&
			tag === "script" &&
			node.namespaceURI === "http://www.w3.org/1999/xhtml" &&
			attributes.has("data-artboard-props") &&
			attributes.get("type")?.value === "application/json";
		if (propertyBlock) foundProperties = true;
		if ((visit.body || propertyBlock) && location?.startTag) {
			const outer = span(location);
			const startTag = span(location.startTag);
			const id = startTag.start;
			const rawTag = html.slice(id, startTag.end);
			const afterName = id + (/^<[^\t\n\f\r />]+/.exec(rawTag)?.[0].length ?? 0);
			const foreign = node.namespaceURI !== "http://www.w3.org/1999/xhtml";
			if (
				elements.has(id) ||
				(parent !== null && (id < parent || outer.end > (elements.get(parent)?.outer.end ?? 0)))
			)
				malformed = true;
			if (
				!location.endTag &&
				!optionalEnd.has(tag) &&
				!(foreign && rawTag.endsWith("/>")) &&
				!voidTags.has(tag)
			)
				malformed = true;
			const text = node.childNodes.map((child) => ("value" in child ? child.value : "")).join("");
			const bindings = [...attributes.keys()].map((name) => name.toLowerCase().split(".")[0]);
			const dynamic = bindings.some(
				(name) => name === "x-bind" || /^(?:x-bind:|:)\[/.test(name ?? ""),
			);
			const elementId = attributes.get("id")?.value;
			const firstClass = attributes.get("class")?.value.trim().split(/\s+/)[0];
			const detail = elementId
				? `#${elementId}`
				: firstClass
					? `.${firstClass}`
					: ` ${text.trim().replace(/\s+/g, " ")}`;
			const declarations =
				propertyBlock && location.endTag
					? readDeclarations(html.slice(startTag.end, span(location.endTag).start))
					: undefined;
			const layer = {
				...(declarations && { properties: declarations.fields }),
				id,
				parent,
				template,
				conditionalTemplate,
				tag,
				label: (tag + detail).trimEnd().slice(0, 64),
				textEditable:
					!foreign &&
					!noText.has(tag) &&
					node.childNodes.every((child) => "value" in child) &&
					!dynamic &&
					!bindings.some((name) =>
						/^(?:x-(?:text|html)|(?:x-bind:|:)(?:text-?content|inner-?(?:html|text)))$/.test(
							name ?? "",
						),
					),
				styleEditable:
					!dynamic && !bindings.some((name) => name === ":style" || name === "x-bind:style"),
			};
			layers.push(layer);
			elements.set(id, {
				...layer,
				...(declarations && { propertyDefaults: declarations.defaults }),
				outer,
				startTag,
				afterName,
				endTag: location.endTag ? span(location.endTag) : undefined,
				attributes,
				text,
			});
			parent = id;
		}
		if ("content" in node && location?.startTag) {
			template = span(location.startTag).start;
			if (attributes.has("x-if") || attributes.has("x-for")) conditionalTemplate = template;
		}
		const children = "content" in node ? node.content.childNodes : node.childNodes;
		for (let i = children.length - 1; i >= 0; i--) {
			const child = children[i];
			if (child)
				stack.push({
					node: child,
					parent,
					template,
					conditionalTemplate,
					body: visit.body || tag === "body",
				});
		}
	}
	let covered = bom;
	for (const part of markup.sort((a, b) => a.start - b.start)) {
		if (part.start > covered && /<\/?[a-z]/i.test(html.slice(covered, part.start)))
			malformed = true;
		covered = Math.max(covered, part.end);
	}
	if (/<\/?[a-z]/i.test(html.slice(covered))) malformed = true;
	let markerName = "data-sb-node";
	for (let suffix = 1; names.has(markerName); suffix++) markerName = `data-sb-node-${suffix}`;
	return { elements, layers, markerName, malformed };
}

export interface SourceSplice {
	start: number;
	expected: string;
	insert: string;
}

/** Returns null when ranges overlap or a splice no longer matches the source. */
export function spliceSource(html: string, splices: readonly SourceSplice[]) {
	let end = html.length;
	const parts: string[] = [];
	for (const { start, expected, insert } of splices.toSorted(
		(a, b) => b.start - a.start || b.expected.length - a.expected.length,
	)) {
		if (
			!Number.isSafeInteger(start) ||
			start < 0 ||
			start + expected.length > end ||
			!html.startsWith(expected, start)
		)
			return null;
		parts.push(html.slice(start + expected.length, end), insert);
		end = start;
	}
	parts.push(html.slice(0, end));
	return parts.reverse().join("");
}

/** Insert after each tag name, before even an unquoted attribute or self-closing slash. */
export function markedHtml(html: string, index: ReturnType<typeof indexArtboard>) {
	const splices = Array.from(index.elements.values(), ({ id, afterName }) => ({
		start: afterName,
		expected: "",
		insert: ` ${index.markerName}="${id}"`,
	}));
	const marked = spliceSource(html, splices);
	if (marked === null) throw new RangeError("Artboard index does not match the HTML");
	return { html: marked, markerName: index.markerName };
}

/** Maps decoded UTF-16 boundaries to source offsets. A multi-code-point reference is indivisible. */
export function sourceOffsets(raw: string, text: string) {
	const offsets = new Map<number, number>();
	let decoded = 0;
	for (const token of raw.matchAll(/&(?:#[xX][\da-fA-F]+|#\d+|[a-zA-Z]\w*);|\r\n?|[\s\S]/gu)) {
		offsets.set(decoded, token.index);
		const rawToken = token[0];
		const value = rawToken.startsWith("\r") ? "\n" : decodeHTMLStrict(rawToken);
		if (!text.startsWith(value, decoded)) return null;
		decoded += value.length;
	}
	offsets.set(decoded, raw.length);
	return decoded === text.length ? offsets : null;
}
