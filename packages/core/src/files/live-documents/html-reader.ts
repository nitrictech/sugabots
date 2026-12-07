import { MAX_ATTACHMENTS_PER_MESSAGE } from "@sugabots/contracts";
import type { HtmlReader } from "@sugabots/contracts/deck-html";
import { editImageAttachmentSchema } from "@sugabots/contracts/operations/files";
import type { Node } from "@tiptap/pm/model";
import { Option, Schema } from "effect";
import { DomUtils, parseDocument } from "htmlparser2";
import { DOMParser } from "linkedom";

/**
 * Reads HTML with linkedom's `DOMParser`, into a page of its own that runs
 * none of its scripts and loads none of its images or styles: how the API
 * reads a deck's HTML, which a bot may have written (see `HtmlReader`).
 */
export const readHtml: HtmlReader = new DOMParser();

const readPicture = Schema.decodeUnknownOption(
	Schema.fromJsonString(
		Schema.Union([editImageAttachmentSchema, Schema.Tuple([editImageAttachmentSchema])]),
	),
);

/**
 * slideImageReplacementParts splits the HTML around pictures whose text overlaps the replacement.
 * A paragraph directly inside a slide box must hold a single text node containing only the
 * picture object, bare or in a one-element JSON array. Returns the full HTML when none match
 * and undefined when the pictures would exceed the edit's part limit.
 */
export function slideImageReplacementParts(prefix: string, replacement: string, suffix: string) {
	const html = prefix + replacement + suffix;
	if (!html.includes("imageAttachment")) return html;
	const start = prefix.length;
	const end = start + replacement.length;
	const fragment = parseDocument(html, { withStartIndices: true, withEndIndices: true });
	const paragraphs = DomUtils.findAll((element) => element.name === "p", fragment.children);
	const parts: Array<string | typeof editImageAttachmentSchema.Type> = [];
	let offset = 0;
	for (const paragraph of paragraphs) {
		const parent = paragraph.parent;
		if (parent?.type !== "tag" || !("data-slide-box" in parent.attribs)) continue;
		const [text] = paragraph.children;
		if (
			paragraph.children.length !== 1 ||
			text?.type !== "text" ||
			text.startIndex == null ||
			text.endIndex == null ||
			text.endIndex < start ||
			text.startIndex >= end
		)
			continue;
		const picture = readPicture(text.data.trim());
		if (Option.isNone(picture)) continue;
		if (parts.length >= 2 * MAX_ATTACHMENTS_PER_MESSAGE) return undefined;
		const part = "imageAttachment" in picture.value ? picture.value : picture.value[0];
		parts.push(html.slice(offset, text.startIndex), part);
		offset = text.endIndex + 1;
	}
	if (!parts.length) return html;
	parts.push(html.slice(offset));
	return parts;
}

/**
 * addsMalformedSlideImage reports whether deck adds an image whose address is missing, blank
 * or looks like markup, or a literal `imageAttachment` field in a paragraph or heading,
 * including speaker notes. Code blocks may show the field as an example. Comparing counts
 * with before() lets an edit keep or remove existing occurrences.
 */
export function addsMalformedSlideImage(deck: Node, before: () => Node | undefined): boolean {
	const added = malformedSlideImages(deck);
	if (!added.size) return false;
	const existing = malformedSlideImages(before());
	return [...added].some(([address, count]) => count > (existing.get(address) ?? 0));
}

function malformedSlideImages(deck: Node | undefined) {
	const counts = new Map<string, number>();
	deck?.descendants((node) => {
		const address = node.attrs.src ?? "";
		if (
			node.type.name === "image" &&
			typeof address === "string" &&
			(!address.trim() || /<img\b/i.test(address) || /^\s*(?:<|\\["'])/.test(address))
		) {
			counts.set(address, (counts.get(address) ?? 0) + 1);
		}
		if (node.type.name === "paragraph" || node.type.name === "heading") {
			const content = node.textContent.trim();
			if (/"imageAttachment"\s*:/.test(content))
				counts.set(content, (counts.get(content) ?? 0) + 1);
		}
	});
	return counts;
}
