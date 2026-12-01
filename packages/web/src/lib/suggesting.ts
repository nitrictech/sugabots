import {
	applySuggestions,
	isSuggestChangesEnabled,
	suggestChanges,
	suggestChangesKey,
	transformToSuggestionTransaction,
	withSuggestChanges,
} from "@handlewithcare/prosemirror-suggest-changes";
import type { CurrentUser } from "@sugabots/contracts";
import {
	holdsSuggestion,
	isSuggestionMark,
	marksOfNodeSuggestion,
	NODE_SUGGESTION,
	nodeSuggestion,
	saysNodeSuggestion,
	suggestionId,
	suggestionsAsAttributes,
} from "@sugabots/contracts/live-document";
import {
	type Editor,
	Extension,
	getTextBetween,
	getTextSerializersFromSchema,
	type Range,
} from "@tiptap/core";
import { DOMParser, DOMSerializer, type Node, type Schema, type Slice } from "@tiptap/pm/model";
import {
	EditorState,
	Plugin,
	type Selection,
	TextSelection,
	type Transaction,
} from "@tiptap/pm/state";
import { v4 as uuidv4 } from "uuid";

/*
 * Suggesting mode in a live document's editor: what a member does while it
 * is on is written into the document as a suggestion, for somebody to accept
 * or reject, and reaches the others in the document as one.
 */

/**
 * Tracks this editor's suggesting mode. Each new suggestion records the member's
 * current name and ID. Configure the editor with `SUGGESTING_CORE_EXTENSIONS`
 * so copied suggestions use the same wording in plain text and HTML.
 */
export function suggestingAs(currentMember: () => Pick<CurrentUser, "id" | "name">) {
	const newSuggestionId = () => {
		const { id, name } = currentMember();
		return suggestionId(uuidv4(), { kind: "member", memberId: id, name });
	};
	return Extension.create({
		name: "suggesting",
		addStorage() {
			return { newSuggestionId };
		},
		dispatchTransaction({ transaction, next }) {
			withSuggestChanges(next, newSuggestionId).call(this.editor.view, transaction);
		},
		addProseMirrorPlugins() {
			return [suggestChanges(), nodeSuggestionsInStep, acceptedOnTheClipboard(this.editor.schema)];
		},
	});
}

declare module "@tiptap/core" {
	interface Storage {
		suggesting: { newSuggestionId: () => string };
	}
}

/** Groups the steps of a deck change under one suggestion so a member can accept or undo them together. */
export function dispatchAsOneChange(editor: Editor, change: Transaction): void {
	const { state, view } = editor;
	if (!isSuggestChangesEnabled(state)) {
		view.dispatch(change);
		return;
	}
	const id = editor.storage.suggesting.newSuggestionId();
	view.dispatch(madeAsItIs(transformToSuggestionTransaction(change, state, () => id)));
}

/** Skips suggestion tracking for changes to box positions and transactions already turned into suggestions. */
export const madeAsItIs = (transaction: Transaction): Transaction =>
	transaction.setMeta(suggestChangesKey, { skip: true });

/** Tiptap's default serializer would put removed words back when the clipboard's plain text is empty. */
export const SUGGESTING_CORE_EXTENSIONS = { clipboardTextSerializer: false } as const;

/**
 * Keeps each node's suggestion marks and the attribute that says them the
 * same, since only the attribute reaches the others in the document. After a
 * change made here, the attribute is written from the marks; after one that
 * arrived from elsewhere, the marks are restored from the attribute.
 */
const nodeSuggestionsInStep = new Plugin({
	appendTransaction(transactions, _before, state) {
		if (!transactions.some((transaction) => transaction.docChanged)) return null;
		const arrived = transactions.some(
			(transaction) => transaction.getMeta(FROM_SYNC)?.isChangeOrigin === true,
		);
		const inStep = state.tr;
		state.doc.descendants((node, position) => {
			if (!saysNodeSuggestion(node)) return;
			const marked = nodeSuggestion(node);
			if (marked === (node.attrs[NODE_SUGGESTION] ?? null)) return;
			if (!arrived) return void inStep.setNodeAttribute(position, NODE_SUGGESTION, marked);
			for (const mark of node.marks) inStep.removeNodeMark(position, mark);
			for (const mark of marksOfNodeSuggestion(node)) inStep.addNodeMark(position, mark);
		});
		if (!inStep.docChanged) return null;
		// Marks restored after a change from elsewhere are nobody's change here to undo. The attribute
		// written after a change made here belongs to that change and is undone with it. Marked not to
		// undo, it would keep the change itself out of undo too: the sync layer records the change and
		// this as one, undoable or not as the last transaction says.
		return arrived ? inStep.setMeta("addToHistory", false) : inStep;
	},
});

/** The key the sync layer marks a transaction with, saying whether the change came from somebody else. */
const FROM_SYNC = "y-sync$";

/** Copies the proposed wording. A suggestion ID belongs to the range where the change was made. */
function acceptedOnTheClipboard(schema: Schema): Plugin {
	// Rich-text paste can supply its own HTML. Read tracked deletions before Strike reads <del>.
	const parser = new DOMParser(schema, [
		{ tag: "del[data-id][data-inline]", ignore: true },
		{ tag: "ins[data-id]", skip: true },
		{ tag: "[data-type='modification'][data-id]", skip: true },
		...DOMParser.fromSchema(schema).rules,
	]);
	const serializer = DOMSerializer.fromSchema(schema);
	const textSerializers = getTextSerializersFromSchema(schema);
	return new Plugin({
		props: {
			clipboardParser: parser,
			transformCopied(slice, view) {
				// A node dragged without being selected first goes as it is, as a block dragged by its handle does.
				if (!holdsSuggestions(slice) || !slice.eq(view.state.selection.content())) return slice;
				return selectionAccepted(view.state).content;
			},
			// As the editor's own does: each range of the selection, as a table's cells are, in document order.
			clipboardTextSerializer(_slice, view) {
				const { document, ranges } = selectionAccepted(view.state);
				const options = { blockSeparator: BLOCK_SEPARATOR, textSerializers };
				return ranges
					.sort((one, other) => one.from - other.from)
					.map((range) => getTextBetween(document, range, options))
					.join(BLOCK_SEPARATOR);
			},
			// As the editor reads pasted text by default, a paragraph for each line with the marks where
			// it lands, but for a suggestion's: pasted inside one, the text is a change of its own.
			clipboardTextParser(text, $context, _plain, view) {
				const marks = $context.marks().filter((mark) => !isSuggestionMark(mark));
				const page = view.dom.ownerDocument;
				const lines = page.createElement("div");
				for (const line of text.split(LINE_BREAKS)) {
					const paragraph = lines.appendChild(page.createElement("p"));
					if (line) paragraph.append(serializer.serializeNode(schema.text(line, marks)));
				}
				return parser.parseSlice(lines, { preserveWhitespace: true, context: $context });
			},
		},
	});
}

/** What the editor's own clipboard text puts between blocks, and between a table's cells. */
const BLOCK_SEPARATOR = "\n\n";

/** Where pasted text is split into paragraphs, as the editor splits it by default. */
const LINE_BREAKS = /(?:\r\n?|\n)+/;

/**
 * What the member has selected, as accepting every pending suggestion would
 * leave it: its content, and its ranges in `document`, the document so
 * accepted. A table's cells are a range each.
 */
function selectionAccepted(state: EditorState): {
	document: Node;
	content: Slice;
	ranges: Range[];
} {
	const { doc, selection } = state;
	const content = selection.content();
	if (!holdsSuggestions(content)) return { document: doc, content, ranges: rangesOf(selection) };
	const accepting = acceptingSuggestions(doc);
	const document = suggestionsAsAttributes(accepting.doc);
	if (selection instanceof TextSelection) {
		// Each end on its own: mapped as a selection, one ending in a block that is removed would be empty.
		const from = accepting.mapping.map(selection.from);
		const to = accepting.mapping.map(selection.to);
		return { document, content: document.slice(from, to, true), ranges: [{ from, to }] };
	}
	// A selected node, the whole document, or a table's cells, each of which knows what it holds.
	const accepted = selection.map(document, accepting.mapping);
	return { document, content: accepted.content(), ranges: rangesOf(accepted) };
}

const rangesOf = (selection: Selection): Range[] =>
	selection.ranges.map(({ $from, $to }) => ({ from: $from.pos, to: $to.pos }));

/** Whether a suggestion waits on anything in `slice`, which accepting it would change. */
const holdsSuggestions = (slice: Slice) => slice.content.content.some(holdsSuggestion);

/** Accepts every pending suggestion in a copy of `document`. Its mapping locates the editor's positions in the result. */
function acceptingSuggestions(document: Node): Transaction {
	const state = EditorState.create({ doc: document });
	let accepting = state.tr;
	applySuggestions(state, (transaction) => {
		accepting = transaction;
	});
	return accepting;
}
