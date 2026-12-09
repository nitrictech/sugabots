import { revertSuggestions } from "@handlewithcare/prosemirror-suggest-changes";
import { getSchema, type JSONContent } from "@tiptap/core";
import { MarkdownManager } from "@tiptap/markdown";
import { Node, type Schema } from "@tiptap/pm/model";
import { EditorState, type Transaction } from "@tiptap/pm/state";
import {
	DECK_SCHEMA,
	type DeckReading,
	deckFromHtml,
	type HtmlReader,
	htmlOfDeck,
	readDeckHtml,
} from "./deck-html.ts";
import {
	MARKDOWN_FILE_KIND,
	MAX_FILE_CONTENT_CHARACTERS,
	MAX_FILE_TITLE_CHARACTERS,
	type RichTextFileKind,
	UNTITLED_FILE_NAMES,
} from "./files.ts";
import {
	holdsSuggestion,
	liveDocumentExtensions,
	suggestionsAsAttributes,
} from "./live-document.ts";
import { SLIDE, SLIDE_BOX } from "./live-slides.ts";
import { withValidContent } from "./valid-content.ts";

/*
 * A live document as text, the form it is kept in outside the editor: every
 * version is a snapshot of it, and bots read and rewrite it. A document's
 * text is markdown, and a deck's is HTML (see `deck-html.ts`). The API's copy
 * of a live document converts with these, and so does anything standing in
 * for it.
 */

const DOCUMENT_EXTENSIONS = liveDocumentExtensions({ kind: MARKDOWN_FILE_KIND, undo: true });
const DOCUMENT_SCHEMA = getSchema(DOCUMENT_EXTENSIONS);
const DOCUMENT_MARKDOWN = new MarkdownManager({ extensions: DOCUMENT_EXTENSIONS });

/** The first document heading or the title box on the first slide, as a single-line file name. */
export function fileNameFromHeading(document: Node): string {
	const kind = liveDocumentKind(document);
	const title =
		kind === "slides"
			? document.firstChild?.firstChild?.content.content.find(
					(box) => box.type.name === SLIDE_BOX && box.attrs.role === "title",
				)
			: document.content.content.find((block) => block.type.name === "heading");
	const name = title
		?.textBetween(0, title.content.size, " ", " ")
		.replaceAll("\0", "")
		.replace(/\s+/gu, " ")
		.trim();
	if (!name) return UNTITLED_FILE_NAMES[kind];
	return name
		.slice(0, MAX_FILE_TITLE_CHARACTERS)
		.replace(/[\uD800-\uDBFF]$/u, "")
		.trimEnd();
}

/** The schema a live document of `kind` has outside the editor, with the editor's nodes and marks. */
export const liveDocumentSchema = (kind: RichTextFileKind): Schema =>
	kind === "slides" ? DECK_SCHEMA : DOCUMENT_SCHEMA;

/**
 * `text`, the text of a file of `kind`, as the live document to open: a
 * document's markdown (`documentFromMarkdown`), or a deck's HTML, read with
 * `reader` (`deckFromHtml`), which throws `DeckHtmlUnreadable` when it can't
 * be read.
 */
export const liveDocumentFromText = (
	kind: RichTextFileKind,
	text: string,
	reader: HtmlReader,
): Node => (kind === "slides" ? deckFromHtml(text, reader) : documentFromMarkdown(text));

/**
 * What `text`, the text a bot wrote in place of a live document of `kind`,
 * says, told apart so that a rewrite which would empty the document or lose
 * some of what it says is refused: the document, or, for a deck's HTML, that
 * it says nothing or can't be read (see `readDeckHtml`). A document's
 * markdown always reads as a document.
 */
export type LiveDocumentReading =
	| { readonly outcome: "read"; readonly document: Node }
	| Exclude<DeckReading, { readonly outcome: "deck" }>;

export function readLiveDocumentText(
	kind: RichTextFileKind,
	text: string,
	reader: HtmlReader,
): LiveDocumentReading {
	if (kind === MARKDOWN_FILE_KIND) return { outcome: "read", document: documentFromMarkdown(text) };
	const reading = readDeckHtml(text, reader);
	return reading.outcome === "deck" ? { outcome: "read", document: reading.deck } : reading;
}

/** The live document as text, as its kind is written, which its schema says: a document as markdown, a deck as HTML. */
export const textOfLiveDocument = (document: Node): string =>
	liveDocumentKind(document) === "slides" ? htmlOfDeck(document) : markdownOfDocument(document);

/** Reverts pending suggestions in a copy. Its mapping locates the accepted content in the editor. */
export function revertingSuggestions(document: Node): Transaction {
	const state = EditorState.create({ doc: document });
	let revert = state.tr;
	revertSuggestions(state, (transaction) => {
		revert = transaction;
	});
	return revert;
}

export const withoutSuggestions = (document: Node): Node =>
	suggestionsAsAttributes(revertingSuggestions(document).doc);

/** The accepted Markdown or deck HTML, including its formatting. */
export const textWithoutSuggestions = (document: Node): string =>
	textOfLiveDocument(holdsSuggestion(document) ? withoutSuggestions(document) : document);

/** An already oversized file can be shortened in steps, and pending suggestions can leave its text unchanged. */
export function charactersOverEditLimit(after: string, before: () => string | undefined): number {
	if (after.length <= MAX_FILE_CONTENT_CHARACTERS) return 0;
	const previous = before();
	if (previous !== undefined && (after.length < previous.length || after === previous)) return 0;
	return after.length - MAX_FILE_CONTENT_CHARACTERS;
}

/**
 * `markdown`, the text of a file that keeps a document as markdown, as a live
 * document, always one its schema holds, whatever `markdown` says: what the
 * schema has no place for is made to fit (see `withValidContent`). Should
 * what was read still not fit, each line of `markdown` is read as a paragraph
 * of its characters instead, so that the editor can show it and none of it is
 * lost.
 */
export function documentFromMarkdown(markdown: string): Node {
	try {
		const read = withValidContent(
			Node.fromJSON(DOCUMENT_SCHEMA, DOCUMENT_MARKDOWN.parse(markdown)),
		);
		read.check();
		return read;
	} catch {
		const lines = { type: "doc", content: linesAsParagraphs(markdown) };
		return withValidContent(Node.fromJSON(DOCUMENT_SCHEMA, lines));
	}
}

const linesAsParagraphs = (text: string): JSONContent[] =>
	text
		.split(/\r?\n/)
		.filter((line) => line.trim() !== "")
		.map((line) => ({ type: "paragraph", content: [{ type: "text", text: line }] }));

/** `document`, a live document of blocks, as markdown. Throws a `RangeError` for a deck, which is written as HTML. */
export function markdownOfDocument(document: Node): string {
	if (liveDocumentKind(document) !== MARKDOWN_FILE_KIND) {
		throw new RangeError("Only a document is written as markdown");
	}
	return DOCUMENT_MARKDOWN.serialize(document.toJSON());
}

/** The kind of live document `document` is, which its schema says. */
export const liveDocumentKind = (document: Node): RichTextFileKind =>
	SLIDE in document.type.schema.nodes ? "slides" : MARKDOWN_FILE_KIND;
