import { type ArtboardPatch, artboardPatchSchema } from "@sugabots/contracts/artboard-patch";
import { acceptsPropertyValue } from "@sugabots/contracts/artboard-properties";
import {
	indexArtboard,
	type SourceElement,
	type SourceSplice as Splice,
	sourceOffsets,
	spliceSource,
} from "@sugabots/contracts/artboard-source";
import { ArtboardPatchRefused } from "@sugabots/contracts/errors/files";
import { MAX_FILE_CONTENT_CHARACTERS } from "@sugabots/contracts/files";
import { ident, lexer, parse, walk } from "css-tree";
import { diffChars } from "diff";
import { Schema } from "effect";

function refuse(reason: ArtboardPatchRefused["reason"]): never {
	throw new ArtboardPatchRefused({ reason });
}

const properties = new Set(
	(
		"color background-color font-size font-weight font-style text-decoration-line line-height letter-spacing padding margin gap border-radius width height min-width min-height max-width max-height top left right bottom opacity text-align display " +
		["padding", "margin"]
			.flatMap((name) => ["top", "right", "bottom", "left"].map((side) => `${name}-${side}`))
			.join(" ")
	).split(" "),
);

function validateStyle(property: string, value: string | null) {
	if (!properties.has(property)) refuse("invalid-property");
	if (value === null) return;
	if (
		!value ||
		value.length > 160 ||
		value.trim() !== value ||
		/[^a-zA-Z0-9%#.,() /+-]|\/\*/.test(value)
	)
		refuse("invalid-value");
	if (property === "display" && !["none", "block", "flex", "grid"].includes(value))
		refuse("invalid-value");
	if (
		/[()]/.test(value) &&
		!(property.endsWith("color") && /^(rgb|hsl)a?\([0-9.% ,/+-]+\)$/i.test(value))
	)
		refuse("invalid-value");
	const ast = parse(value, { context: "value", onParseError: () => refuse("invalid-value") });
	if (!lexer.matchProperty(property, ast).matched) refuse("invalid-value");
	walk(ast, (node) => {
		if (node.type === "Dimension" && !/^(?:em|rem|px)$/i.test(node.unit)) refuse("invalid-value");
		if (node.type === "Dimension" || node.type === "Percentage" || node.type === "Number") {
			const numericValue = Number(node.value);
			if (
				!Number.isFinite(numericValue) ||
				Math.abs(numericValue) > 10000 ||
				(property === "opacity" &&
					(numericValue < 0 || numericValue > (node.type === "Percentage" ? 100 : 1)))
			)
				refuse("invalid-value");
		}
	});
}

function changeStyle(style: string, property: string, value: string | null) {
	validateStyle(property, value);
	const declarations = parse(style, { context: "declarationList", positions: true });
	if (declarations.type !== "DeclarationList") refuse("unsupported-style");

	let changed: Splice | undefined;
	for (const declaration of declarations.children) {
		if (
			declaration.type !== "Declaration" ||
			ident.decode(declaration.property).toLowerCase() !== property
		)
			continue;
		const oldValue = declaration.value;
		if (changed || !declaration.loc || !oldValue.loc) refuse("unsupported-style");

		let start = declaration.loc.start.offset;
		let end = declaration.loc.end.offset;
		if (value === null) {
			if (style[end] === ";") end++;
		} else {
			start = oldValue.loc.start.offset;
			// The Value range includes whitespace and comments after its last token.
			const lastToken = oldValue.type === "Value" ? oldValue.children.last : null;
			end = lastToken?.loc?.end.offset ?? oldValue.loc.end.offset;
		}
		changed = { start, expected: style.slice(start, end), insert: value ?? "" };
	}
	if (changed || value === null) return changed;
	const last = declarations.children.last;
	const separator = last?.loc?.end.offset === style.length ? ";" : "";
	return { start: style.length, expected: "", insert: `${separator}${property}: ${value}` };
}

const escapeText = (value: string) =>
	value
		.replaceAll("&", "&amp;")
		.replaceAll("\r", "&#13;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;");

/** Retain entity spellings and line endings in equal runs of decoded text. */
function replaceDecoded(raw: string, old: string, value: string, encode: (text: string) => string) {
	if (old === value) return raw;
	if (raw === encode(old) || !value) return encode(value);
	const offsets = sourceOffsets(raw, old) ?? refuse("verification-failed");
	const changes = diffChars(old, value, { maxEditLength: 2048 });
	if (!changes) refuse("text-diff-limit");
	let oldOffset = 0;
	return changes
		.map((change) => {
			const start = oldOffset;
			if (!change.added) oldOffset += change.value.length;
			if (change.removed) return "";
			if (change.added) return encode(change.value);
			let left = start,
				right = oldOffset;
			while (left < right && !offsets.has(left)) left++;
			while (right > left && !offsets.has(right)) right--;
			return (
				encode(old.slice(start, left)) +
				(left < right ? raw.slice(offsets.get(left), offsets.get(right)) : "") +
				encode(old.slice(right, oldOffset))
			);
		})
		.join("");
}

function spliceStyle(style: string, edit: Splice) {
	if (!style.startsWith(edit.expected, edit.start)) refuse("verification-failed");
	return style.slice(0, edit.start) + edit.insert + style.slice(edit.start + edit.expected.length);
}
function attributeSplice(
	html: string,
	node: SourceElement,
	name: string,
	value: string,
	styleEdits: Splice[],
): Splice {
	const attr = node.attributes.get(name);
	const span = attr?.valueSpan;
	const start = span?.start ?? attr?.end ?? node.afterName;
	const raw = html.slice(start, span?.end ?? start);
	const quote = attr?.quote ?? "";
	const escaped = (text: string) =>
		escapeText(text).replaceAll(quote === "'" ? "'" : '"', quote === "'" ? "&#39;" : "&quot;");
	let content = raw;
	if (name === "style") {
		let style = attr?.value ?? "";
		for (const edit of styleEdits) {
			const offsets = sourceOffsets(content, style) ?? refuse("verification-failed");
			const left = offsets.get(edit.start) ?? refuse("unsupported-style");
			const right = offsets.get(edit.start + edit.expected.length) ?? refuse("unsupported-style");
			content = content.slice(0, left) + escaped(edit.insert) + content.slice(right);
			style = spliceStyle(style, edit);
		}
	} else content = replaceDecoded(content, attr?.value ?? "", value, escaped);
	const delimiter = !quote && (!span || !content || /[\s"'=<>\x60]/.test(content)) ? '"' : "";
	const prefix = span ? "" : attr ? "=" : ` ${name}=`;
	return { start, expected: raw, insert: prefix + delimiter + content + delimiter };
}

/** Apply an atomic batch to the exact HTML of the revision owning nodeId. */
export function applyArtboardPatch(html: string, patch: ArtboardPatch) {
	if (!Schema.is(artboardPatchSchema)(patch)) refuse("invalid-patch");
	const before = indexArtboard(html);
	if (before.malformed) refuse("malformed-html");
	const node = before.elements.get(patch.nodeId) ?? refuse("missing-node");
	const splices: Splice[] = [];
	const styleEdits: Splice[] = [];
	const editedProperties = new Set<string>();
	const attrs = new Map<string, string>();
	let text: string | undefined;
	let structural: "remove" | "duplicate" | undefined;
	for (const edit of patch.edits) {
		switch (edit.op) {
			case "setPropertyDefault": {
				if (patch.edits.length !== 1) refuse("overlapping-edits");
				if (!node.properties || !Object.hasOwn(node.properties, edit.name))
					refuse("invalid-property");
				const field = node.properties[edit.name];
				if (!field || !acceptsPropertyValue(field, edit.value)) refuse("invalid-value");
				const raw = html.slice(node.startTag.end, node.endTag?.start);
				const token = node.propertyDefaults?.get(edit.name) ?? refuse("invalid-property");
				if (field.default === edit.value) break;
				const insert = JSON.stringify(edit.value).replaceAll("<", "\\u003c");
				splices.push({
					start: node.startTag.end + token.offset,
					expected: raw.slice(token.offset, token.offset + token.length),
					insert,
				});
				text = (
					raw.slice(0, token.offset) +
					insert +
					raw.slice(token.offset + token.length)
				).replace(/\r\n?/g, "\n");
				break;
			}
			case "setText": {
				if (!node.textEditable) refuse("protected-text");
				if (text !== undefined) refuse("overlapping-edits");
				text = edit.text;
				const start = node.startTag.end;
				const expected = html.slice(start, node.endTag?.start ?? node.outer.end);
				const skipsNewline = node.tag === "pre" || node.tag === "listing";
				const ignored = skipsNewline ? (/^\r\n?|^\n/.exec(expected)?.[0] ?? "") : "";
				const content = replaceDecoded(expected.slice(ignored.length), node.text, text, escapeText);
				const prefix = ignored || (skipsNewline && content.startsWith("\n") ? "\n" : "");
				splices.push({ start, expected, insert: prefix + content });
				break;
			}
			case "setAttribute":
				if (edit.name === "alt" && node.tag !== "img") refuse("invalid-attribute");
				if (attrs.has(edit.name)) refuse("overlapping-edits");
				if (node.attributes.get(edit.name)?.value !== edit.value) attrs.set(edit.name, edit.value);
				break;
			case "setStyle": {
				if (!node.styleEditable) refuse("bound-style");
				const style = attrs.get("style") ?? node.attributes.get("style")?.value ?? "";
				if (editedProperties.has(edit.property)) refuse("overlapping-edits");
				editedProperties.add(edit.property);
				let changed: Splice | undefined;
				try {
					changed = changeStyle(style, edit.property, edit.value);
				} catch (error) {
					if (error instanceof ArtboardPatchRefused) throw error;
					refuse("unsupported-style");
				}
				if (changed && changed.expected !== changed.insert) {
					styleEdits.push(changed);
					attrs.set("style", spliceStyle(style, changed));
				}
				break;
			}
			default: {
				if (patch.edits.length !== 1) refuse("overlapping-edits");
				structural = edit.op;
				const outer = html.slice(node.id, node.outer.end);
				if (edit.op === "remove") splices.push({ start: node.id, expected: outer, insert: "" });
				else {
					for (const child of before.elements.values())
						if (
							child.id >= node.id &&
							child.id < node.outer.end &&
							(child.tag === "script" || child.attributes.has("id"))
						)
							refuse("unsafe-duplicate");
					splices.push({ start: node.outer.end, expected: "", insert: outer });
				}
			}
		}
	}
	for (const [name, value] of attrs)
		splices.push(attributeSplice(html, node, name, value, styleEdits));
	const result = spliceSource(html, splices) ?? refuse("overlapping-edits");
	if (result.length > MAX_FILE_CONTENT_CHARACTERS) refuse("size-limit");
	const after = indexArtboard(result);
	const delta = result.length - html.length;
	const shifted = (id: number) =>
		id > node.id && (!structural || id >= node.outer.end) ? id + delta : id;
	let expectedCount = before.elements.size;
	for (const old of before.elements.values()) {
		const inside = old.id >= node.id && old.id < node.outer.end;
		if (inside && structural === "remove") {
			expectedCount--;
			continue;
		}
		const id = shifted(old.id);
		const current = after.elements.get(id);
		const parent = old.parent === null ? null : shifted(old.parent);
		if (
			current?.tag !== old.tag ||
			current.parent !== parent ||
			current.text !== (old.id === node.id ? (text ?? old.text) : old.text)
		)
			refuse("verification-failed");
		if (inside && structural === "duplicate") {
			expectedCount++;
			const copy = after.elements.get(old.id + delta);
			if (
				copy?.tag !== old.tag ||
				copy.parent !== (old.id === node.id ? parent : (old.parent ?? 0) + delta)
			)
				refuse("verification-failed");
		}
	}
	if (after.malformed || after.elements.size !== expectedCount) refuse("verification-failed");
	for (const [name, value] of attrs)
		if (after.elements.get(node.id)?.attributes.get(name)?.value !== value)
			refuse("verification-failed");
	return { html: result, nodeId: structural === "remove" ? null : node.id };
}
