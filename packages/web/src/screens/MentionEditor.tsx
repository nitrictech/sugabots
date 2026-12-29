import { splitAroundMentions } from "@sugabots/contracts";
import {
	type ClipboardEvent,
	type FocusEvent,
	type KeyboardEvent,
	type Ref,
	useCallback,
	useEffect,
	useEffectEvent,
	useImperativeHandle,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { createPortal } from "react-dom";
import { MentionCard } from "./MentionCard.tsx";
import {
	MentionChip,
	type MentionTarget,
	mentionTargetKey,
	targetWithHandle,
} from "./mentions.tsx";

/*
 * A message box whose text is plain, with `@handle` for a mention, but which
 * draws each finished mention of somebody it knows, or of everyone, as a chip:
 * kept whole, removed with one Backspace, and a button for the mention's card.
 * A mention is finished once whitespace follows it, so one still being typed
 * stays text for the mention menu to complete.
 *
 * A chip can take the focus, to open its card from the keyboard, but nothing
 * is typed into it: typing there goes on in the text after it, and Backspace
 * or Delete removes it.
 *
 * The browser edits the box; after each edit its text is read back, the
 * chips are drawn again where they changed, and the caret is put back where
 * it was in the text. Offsets are into the plain text, where a chip counts as
 * its `@handle`.
 */

export interface MentionEditorHandle {
	focus: () => void;
	/**
	 * Replaces the text from `start` to `end` with `text`, as typing it would,
	 * and focuses the box with the caret after it.
	 */
	replace: (range: TextRange, text: string) => void;
}

/** A stretch of the box's text, by offsets into it. */
interface TextRange {
	start: number;
	end: number;
}

/** A finished mention's `@handle` in the text, and whom it names. */
type Segment = { kind: "text"; text: string } | { kind: "mention"; target: MentionTarget };

/** Marks a chip, holding the `@handle` it stands for. */
const MENTION_ATTRIBUTE = "data-mention";
/** What, straight after a mention, would be read as more of its handle, or as a mention of its own. */
const RUNS_ON_INTO_MENTION = /[a-z0-9@-]/i;

/** Marks the `<br>` that gives an empty last line its height, which is not part of the text. */
const FILLER_ATTRIBUTE = "data-filler";

export function MentionEditor({
	ref,
	id,
	label,
	placeholder,
	readOnly = false,
	value,
	onValueChange,
	onCaretChange,
	mentionable,
	maxLength,
	onKeyDown,
	onPaste,
	onFocus,
	onBlur,
	...aria
}: {
	ref?: Ref<MentionEditorHandle>;
	id: string;
	/** Names the box for assistive technology. */
	label: string;
	/** What the empty box says. */
	placeholder: string;
	/** Keep the draft focused while its first message is sent. */
	readOnly?: boolean;
	value: string;
	/** The new text, and where the caret is in it. */
	onValueChange: (value: string, caret: number) => void;
	/** Where the caret moved to in the text, while the box has the focus. */
	onCaretChange: (caret: number) => void;
	/** Who a mention can name, drawn as a chip when it is finished. */
	mentionable: readonly MentionTarget[];
	maxLength: number;
	onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
	/** Called first; text is pasted as plain text unless this prevents it. */
	onPaste: (event: ClipboardEvent<HTMLDivElement>) => void;
	onFocus: (event: FocusEvent<HTMLDivElement>) => void;
	onBlur: (event: FocusEvent<HTMLDivElement>) => void;
	"aria-controls"?: string;
	"aria-activedescendant"?: string;
	"aria-describedby"?: string;
}) {
	const box = useRef<HTMLDivElement>(null);
	// Chips are drawn here, off the page, and copied into the box: React cannot draw into a box the browser edits.
	const [templates] = useState(() => document.createElement("div"));
	const composing = useRef(false);
	/** Whether the focus comes from a click, which places the caret itself. */
	const pointing = useRef(false);
	/**
	 * The chip whose card is open, whom it names, and where the text goes on
	 * after it, kept while the card closes so it has something to show as it
	 * fades out. The place is kept as an offset, as the chip may be drawn again.
	 */
	const [card, setCard] = useState<{ chip: HTMLElement; target: MentionTarget; after: number }>();
	const [cardOpen, setCardOpen] = useState(false);

	/** Opens the card of the mention `chip` stands for, if whoever it names can still be mentioned. */
	function openCard(root: HTMLElement, chip: HTMLElement) {
		const handle = chip.getAttribute(MENTION_ATTRIBUTE);
		const target = handle && targetWithHandle(mentionable, handle.slice(1));
		if (!target) return;
		// Copied from a template, so React does not keep it up to date.
		chip.setAttribute("aria-expanded", "true");
		setCard({ chip, target, after: rangeOfChip(root, chip).end });
		setCardOpen(true);
	}

	function changeCardOpen(open: boolean) {
		setCardOpen(open);
		if (!open) card?.chip.setAttribute("aria-expanded", "false");
	}

	/** Focuses the box with the caret at `offset`, where typing goes on. */
	function typeAt(offset: number) {
		const root = box.current;
		if (!root) return;
		root.focus({ preventScroll: true });
		placeCaret(root, offset);
	}

	/**
	 * A key pressed on a chip with the focus: Enter or Space opens its card,
	 * and Escape is the composer's, as in the text. Backspace or Delete removes
	 * the chip, and anything typed goes on in the text after it.
	 */
	function onChipKeyDown(
		event: KeyboardEvent<HTMLDivElement>,
		root: HTMLElement,
		chip: HTMLElement,
	) {
		if (event.key === "Enter" || event.key === " ") {
			event.preventDefault();
			openCard(root, chip);
			return;
		}
		if (event.key === "Escape") {
			onKeyDown(event);
			return;
		}
		if (event.key === "Backspace" || event.key === "Delete") {
			event.preventDefault();
			const range = rangeOfChip(root, chip);
			root.focus({ preventScroll: true });
			replace(range, "");
			return;
		}
		// The focus moves before the key lands, so what it types goes into the text.
		if (typesCharacter(event)) typeAt(rangeOfChip(root, chip).end);
	}

	/**
	 * Draws the box again where it differs from what it holds: its chips kept,
	 * and the mentions finished in its text made chips, keeping the caret at
	 * `caret`.
	 */
	const redraw = useCallback(
		(caret?: number) => {
			const root = box.current;
			if (!root) return;
			const segments = segmentsOfBox(root, mentionable);
			if (buildSignature(segments) === readDrawnSignature(root)) return;
			drawSegments(root, segments, templates);
			if (caret !== undefined) placeCaret(root, caret);
		},
		[mentionable, templates],
	);

	// Drawn afresh when the value changes from outside, such as a sent draft cleared or a
	// chosen mention written in.
	useLayoutEffect(() => {
		const root = box.current;
		if (!root || readText(root) === value) return;
		drawSegments(root, parseSegments(value, mentionable, { endFinishes: true }), templates);
		if (document.activeElement === root) placeCaret(root, value.length);
	}, [value, mentionable, templates]);

	// Drawn again when who can be mentioned changes.
	useLayoutEffect(() => {
		const root = box.current;
		redraw(root && document.activeElement === root ? readCaret(root) : undefined);
	}, [redraw]);

	useImperativeHandle(ref, () => ({
		focus: () => box.current?.focus(),
		replace: (range, text) => {
			box.current?.focus();
			replace(range, text);
		},
	}));

	// The keyboard can shorten a draft that already scrolls, leaving its caret below the last visible line.
	useEffect(() => {
		const root = box.current;
		if (!root) return;
		const observer = new ResizeObserver(() => scrollCaretIntoView(root));
		observer.observe(root);
		return () => observer.disconnect();
	}, []);

	// React's `onBeforeInput` is made from other events and has no `inputType`, so the browser's own is heard.
	const breakLine = useEffectEvent(() => insert("\n"));
	useEffect(() => {
		const root = box.current;
		if (!root) return;
		function keepLinesAsBreaks(event: InputEvent) {
			// Lines are breaks in the text, not the blocks the browser would add.
			if (event.inputType !== "insertParagraph" && event.inputType !== "insertLineBreak") return;
			event.preventDefault();
			breakLine();
		}
		root.addEventListener("beforeinput", keepLinesAsBreaks);
		return () => root.removeEventListener("beforeinput", keepLinesAsBreaks);
	}, []);

	// Contenteditable has no `select` event; the document says when its selection moves.
	useEffect(() => {
		function caretMoved() {
			const root = box.current;
			if (root && document.activeElement === root) onCaretChange(readCaret(root));
		}
		document.addEventListener("selectionchange", caretMoved);
		return () => document.removeEventListener("selectionchange", caretMoved);
	}, [onCaretChange]);

	/** Reads the edited box back, draws any mention it finished, and reports the text. */
	function readBack() {
		const root = box.current;
		if (!root || composing.current) return;
		const text = readText(root).slice(0, maxLength);
		const caret = Math.min(readCaret(root), text.length);
		redraw(caret);
		onValueChange(text, caret);
	}

	/** Replaces the selection with `inserted`, as typing it would. */
	function insert(inserted: string) {
		const root = box.current;
		if (root) replace(readSelection(root), inserted);
	}

	/** Replaces the text from `start` to `end` with `inserted`, leaving the caret after it. */
	function replace({ start, end }: TextRange, inserted: string) {
		const root = box.current;
		if (!root) return;
		const current = readText(root);
		const text = `${current.slice(0, start)}${inserted}${current.slice(end)}`.slice(0, maxLength);
		const caret = Math.min(start + inserted.length, text.length);
		drawSegments(root, parseSegments(text, mentionable, { endFinishes: true }), templates);
		placeCaret(root, caret);
		onValueChange(text, caret);
	}

	return (
		<div className="relative min-w-0 flex-1">
			{value === "" && (
				// On a phone, as big as the field under it, which types at 16px there; see `phone-fields.css`.
				<span
					aria-hidden
					className="pointer-events-none absolute inset-x-0 top-0 truncate py-0.5 text-sm text-muted-foreground max-md:text-base leading-6"
				>
					{placeholder}
				</span>
			)}
			{/* biome-ignore lint/a11y/useSemanticElements: a textarea cannot hold a mention's face. */}
			<div
				ref={box}
				id={id}
				role="textbox"
				tabIndex={0}
				contentEditable={!readOnly}
				aria-readonly={readOnly}
				suppressContentEditableWarning
				aria-label={label}
				aria-multiline
				aria-autocomplete="list"
				{...aria}
				onInput={readBack}
				onCompositionStart={() => {
					composing.current = true;
				}}
				onCompositionEnd={() => {
					composing.current = false;
					readBack();
				}}
				onClick={(event) => {
					const chip = chipAt(event.currentTarget, event.target);
					if (chip) openCard(event.currentTarget, chip);
				}}
				onKeyDown={(event) => {
					if (readOnly) return;
					const root = event.currentTarget;
					const focusedChip = chipAt(root, event.target);
					if (focusedChip) {
						onChipKeyDown(event, root, focusedChip);
						return;
					}
					onKeyDown(event);
					if (event.defaultPrevented || event.nativeEvent.isComposing) return;
					// A chip can't be edited, so the browser stops a jump or a selection to the line's end at it.
					const toLine = lineKey(event);
					if (toLine) {
						event.preventDefault();
						const { anchor, focus } = readDirectedSelection(root);
						const target = lineEdge(readText(root), focus, toLine);
						if (event.shiftKey) selectBetween(root, anchor, target);
						else placeCaret(root, target);
						return;
					}
					if (event.key === "Backspace" && event.metaKey) {
						const { start, end } = readSelection(root);
						if (start !== end) return;
						event.preventDefault();
						replace({ start: lineEdge(readText(root), start, "start"), end }, "");
						return;
					}
					if (event.key === "Backspace" || event.key === "Delete") {
						const chip = chipBesideCaret(root, event.key);
						if (!chip) return;
						event.preventDefault();
						replace(chip, "");
					}
				}}
				onPaste={(event) => {
					if (readOnly) {
						event.preventDefault();
						return;
					}
					onPaste(event);
					if (event.defaultPrevented) return;
					// Pasted as text, never as the formatting it was copied with.
					event.preventDefault();
					insert(event.clipboardData.getData("text/plain"));
					// Canceling the paste also cancels native scrolling. Wait for the draft to wrap.
					const root = event.currentTarget;
					requestAnimationFrame(() => scrollCaretIntoView(root));
				}}
				onPointerDown={(event) => {
					pointing.current = document.activeElement !== event.currentTarget;
				}}
				onFocus={(event) => {
					const pointed = pointing.current;
					pointing.current = false;
					// A chip taking the focus leaves the text, and the caret, as they are.
					if (event.target !== event.currentTarget) return;
					// A draft kept from an earlier visit is picked up at its end, not before its first
					// word, unless a click put the caret where it landed.
					if (!pointed) placeCaret(event.currentTarget, readText(event.currentTarget).length);
					onFocus(event);
				}}
				onBlur={(event) => {
					if (event.target === event.currentTarget) onBlur(event);
				}}
				className="block max-h-chat-draft min-h-7 overflow-x-hidden overflow-y-auto whitespace-pre-wrap break-words py-0.5 text-sm text-foreground leading-6 outline-none"
			/>
			{createPortal(
				mentionable.map((target) => (
					<MentionChip
						key={mentionTargetKey(target)}
						target={target}
						{...{ [MENTION_ATTRIBUTE]: `@${target.handle}` }}
						contentEditable={false}
						role="button"
						tabIndex={0}
						aria-haspopup="dialog"
						aria-expanded={false}
						className="mx-0 select-none"
					/>
				)),
				templates,
			)}
			{card && (
				<MentionCard
					target={card.target}
					open={cardOpen}
					onOpenChange={changeCardOpen}
					opensFrom={{ chip: card.chip, returnFocus: () => typeAt(card.after) }}
				/>
			)}
		</div>
	);
}

/** The chip in `root` that `target`, where an event happened, is in, if any. */
function chipAt(root: HTMLElement, target: EventTarget): HTMLElement | undefined {
	if (!(target instanceof Element)) return undefined;
	const chip = target.closest<HTMLElement>(`[${MENTION_ATTRIBUTE}]`);
	return chip && root.contains(chip) ? chip : undefined;
}

/** Where `chip`, one of `root`'s, is in the text. */
function rangeOfChip(root: HTMLElement, chip: HTMLElement): TextRange {
	const index = [...root.childNodes].indexOf(chip);
	return {
		start: measureTextOffset(root, root, index),
		end: measureTextOffset(root, root, index + 1),
	};
}

/** Whether `event` types a character, rather than being a shortcut or a key that moves or deletes. */
function typesCharacter(event: KeyboardEvent): boolean {
	return event.key.length === 1 && !event.ctrlKey && !event.metaKey;
}

/**
 * `text` split into plain runs and the finished mentions of anyone in
 * `mentionable`: those followed by whitespace, or with `endFinishes`, by the
 * end of the text, as in a draft written elsewhere.
 */
function parseSegments(
	text: string,
	mentionable: readonly MentionTarget[],
	{ endFinishes }: { endFinishes: boolean },
): Segment[] {
	const parts = splitAroundMentions(text);
	const segments: Segment[] = [];
	for (const [index, part] of parts.entries()) {
		if (index % 2 === 0) {
			pushText(segments, part);
			continue;
		}
		const target = targetWithHandle(mentionable, part);
		const after = parts[index + 1] ?? "";
		const finished =
			/^\s/.test(after) || (endFinishes && index === parts.length - 2 && after === "");
		if (target && finished) segments.push({ kind: "mention", target });
		else pushText(segments, `@${part}`);
	}
	return segments;
}

/**
 * What the edited box holds: the chips it has, kept while whoever they name
 * can still be mentioned, and its text with the mentions finished in it.
 */
function segmentsOfBox(root: HTMLElement, mentionable: readonly MentionTarget[]): Segment[] {
	const segments: Segment[] = [];
	let run = "";
	const endRun = () => {
		for (const segment of parseSegments(run, mentionable, { endFinishes: false })) {
			if (segment.kind === "text") pushText(segments, segment.text);
			else segments.push(segment);
		}
		run = "";
	};
	root.childNodes.forEach((node, index) => {
		const handle = node instanceof HTMLElement ? node.getAttribute(MENTION_ATTRIBUTE) : null;
		const target = handle && targetWithHandle(mentionable, handle.slice(1));
		if (!target) {
			run += textOfNode(node, index);
			return;
		}
		endRun();
		segments.push({ kind: "mention", target });
	});
	endRun();
	return segments;
}

function pushText(segments: Segment[], text: string) {
	const last = segments.at(-1);
	if (last?.kind === "text") last.text += text;
	else if (text !== "") segments.push({ kind: "text", text });
}

/** What `segments` draw, to tell whether the box already shows them. */
function buildSignature(segments: readonly Segment[]): string {
	return JSON.stringify({
		drawn: segments.map((segment) =>
			segment.kind === "text" ? segment.text : { mention: segment.target.handle },
		),
		filler: needsFiller(segments),
	});
}

/**
 * Whether the box needs a filler at its end: empty, or ending in a new line,
 * for that line to have its height, or in a chip, for the caret to have
 * somewhere after it.
 */
function needsFiller(segments: readonly Segment[]): boolean {
	const last = segments.at(-1);
	return !last || last.kind === "mention" || last.text.endsWith("\n");
}

/** The signature of what the box shows now. */
function readDrawnSignature(root: HTMLElement): string {
	const drawn: (string | { mention: string })[] = [];
	let filler = false;
	for (const node of root.childNodes) {
		if (node instanceof HTMLElement && node.hasAttribute(FILLER_ATTRIBUTE)) {
			filler = node === root.lastChild;
			continue;
		}
		if (node instanceof HTMLElement && node.hasAttribute(MENTION_ATTRIBUTE)) {
			drawn.push({ mention: (node.getAttribute(MENTION_ATTRIBUTE) ?? "").slice(1) });
		} else if (node.nodeType === Node.TEXT_NODE) {
			const last = drawn.at(-1);
			if (typeof last === "string") drawn[drawn.length - 1] = last + (node.textContent ?? "");
			else drawn.push(node.textContent ?? "");
		} else {
			// Anything the browser added, such as a line as a block, is drawn again.
			return "";
		}
	}
	return JSON.stringify({ drawn: drawn.filter((part) => part !== ""), filler });
}

function drawSegments(root: HTMLElement, segments: readonly Segment[], templates: HTMLElement) {
	const nodes: Node[] = segments.map((segment) => {
		if (segment.kind === "text") return document.createTextNode(segment.text);
		const template = templates.querySelector(`[${MENTION_ATTRIBUTE}="@${segment.target.handle}"]`);
		return template?.cloneNode(true) ?? document.createTextNode(`@${segment.target.handle}`);
	});
	if (needsFiller(segments)) {
		const filler = document.createElement("br");
		filler.setAttribute(FILLER_ATTRIBUTE, "");
		nodes.push(filler);
	}
	root.replaceChildren(...nodes);
}

/** The box's text: chips as their `@handle`, lines the browser made as new lines. */
function readText(root: Node): string {
	let text = "";
	root.childNodes.forEach((node, index) => {
		text += textOfNode(node, index);
	});
	return text;
}

function textOfNode(node: Node, index: number): string {
	if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? "";
	if (!(node instanceof HTMLElement)) return "";
	if (node.hasAttribute(MENTION_ATTRIBUTE)) return chipText(node);
	if (node.hasAttribute(FILLER_ATTRIBUTE)) return "";
	// The browser keeps a line break at the end of a box it empties, to give it height; it adds no line.
	if (node.tagName === "BR") return node.nextSibling ? "\n" : "";
	const inner = readText(node);
	return (node.tagName === "DIV" || node.tagName === "P") && index > 0 ? `\n${inner}` : inner;
}

/**
 * A chip's `@handle`, and a space after it when what follows would otherwise
 * run on into the handle, as when the space after a chip is deleted: the
 * mention is still sent as one.
 */
function chipText(chip: HTMLElement): string {
	const handle = chip.getAttribute(MENTION_ATTRIBUTE) ?? "";
	const next = chip.nextSibling;
	const following =
		next instanceof HTMLElement && next.hasAttribute(MENTION_ATTRIBUTE)
			? "@"
			: (next?.textContent?.[0] ?? "");
	return RUNS_ON_INTO_MENTION.test(following) ? `${handle} ` : handle;
}

/** How far into the text a point in the box is. */
function measureTextOffset(root: HTMLElement, container: Node, offset: number): number {
	if (container === root || !root.contains(container)) {
		return [...root.childNodes]
			.slice(0, offset)
			.reduce((sum, node, index) => sum + textOfNode(node, index).length, 0);
	}
	let total = 0;
	for (const [index, node] of root.childNodes.entries()) {
		if (node === container || node.contains(container)) {
			if (node.nodeType === Node.TEXT_NODE) return total + offset;
			if (node instanceof HTMLElement && node.hasAttribute(MENTION_ATTRIBUTE)) {
				return total + textOfNode(node, index).length;
			}
			return total + measureTextOffset(node as HTMLElement, container, offset);
		}
		total += textOfNode(node, index).length;
	}
	return total;
}

/**
 * Where the chip is that `key` would remove, right before the caret for
 * Backspace or right after it for Delete; none while text is selected.
 */
function chipBesideCaret(root: HTMLElement, key: "Backspace" | "Delete"): TextRange | undefined {
	const { start, end } = readSelection(root);
	if (start !== end) return undefined;
	let offset = 0;
	for (const [index, node] of root.childNodes.entries()) {
		const length = textOfNode(node, index).length;
		const chip = { start: offset, end: offset + length };
		const isChip = node instanceof HTMLElement && node.hasAttribute(MENTION_ATTRIBUTE);
		if (isChip && (key === "Backspace" ? chip.end : chip.start) === start) return chip;
		offset += length;
	}
	return undefined;
}

function readSelection(root: HTMLElement): TextRange {
	const selection = document.getSelection();
	if (!selection || selection.rangeCount === 0 || !root.contains(selection.anchorNode)) {
		const end = readText(root).length;
		return { start: end, end };
	}
	const range = selection.getRangeAt(0);
	return {
		start: measureTextOffset(root, range.startContainer, range.startOffset),
		end: measureTextOffset(root, range.endContainer, range.endOffset),
	};
}

function readCaret(root: HTMLElement): number {
	return readSelection(root).end;
}

/** Where `offset` into the text is in the box, after a chip it falls inside. */
function pointAt(root: HTMLElement, offset: number): { node: Node; offset: number } {
	let remaining = offset;
	for (const [index, node] of root.childNodes.entries()) {
		const length = textOfNode(node, index).length;
		if (node.nodeType === Node.TEXT_NODE && remaining <= length) return { node, offset: remaining };
		// Right before a chip is before it; anywhere inside one is after it.
		if (remaining === 0) return { node: root, offset: index };
		if (remaining < length) return { node: root, offset: index + 1 };
		remaining -= length;
	}
	const filler =
		root.lastChild instanceof HTMLElement && root.lastChild.hasAttribute(FILLER_ATTRIBUTE);
	return { node: root, offset: filler ? root.childNodes.length - 1 : root.childNodes.length };
}

/** Scrolls only the draft, after a paste or a change to the space it has. */
function scrollCaretIntoView(root: HTMLElement) {
	if (document.activeElement !== root || root.scrollHeight <= root.clientHeight) return;
	const selection = document.getSelection();
	if (!selection?.isCollapsed || !root.contains(selection.focusNode)) return;

	const caret = caretBounds(selection.getRangeAt(0));
	if (!caret) {
		root.scrollTop = root.scrollHeight;
		return;
	}
	const top = root.getBoundingClientRect().top;
	const bottom = top + root.clientHeight;
	if (caret.bottom > bottom) root.scrollTop += Math.ceil(caret.bottom - bottom);
	else if (caret.top < top) root.scrollTop -= Math.ceil(top - caret.top);
}

/** The caret's line, or undefined at the end of the draft. */
function caretBounds(range: Range): DOMRect | undefined {
	const { startContainer: node, startOffset: offset } = range;
	if (node instanceof Text && offset < node.length) return range.getBoundingClientRect();

	// After a line break the range can have no rectangle. A chip that follows starts that line.
	const next = node instanceof Text ? node.nextSibling : node.childNodes[offset];
	return next instanceof Element && next.hasAttribute(MENTION_ATTRIBUTE)
		? next.getBoundingClientRect()
		: undefined;
}

/** Puts the caret `offset` into the text, after a chip it falls inside. */
function placeCaret(root: HTMLElement, offset: number) {
	selectBetween(root, offset, offset);
}

/** Selects the text from `anchor` to `focus`, which may be before it. */
function selectBetween(root: HTMLElement, anchor: number, focus: number) {
	const selection = document.getSelection();
	if (!selection) return;
	const from = pointAt(root, anchor);
	const to = pointAt(root, focus);
	selection.setBaseAndExtent(from.node, from.offset, to.node, to.offset);
}

/** The selection as offsets into the text: where it was started, and where it ends now. */
function readDirectedSelection(root: HTMLElement): { anchor: number; focus: number } {
	const selection = document.getSelection();
	if (!selection?.anchorNode || !selection.focusNode || !root.contains(selection.anchorNode)) {
		const end = readText(root).length;
		return { anchor: end, focus: end };
	}
	return {
		anchor: measureTextOffset(root, selection.anchorNode, selection.anchorOffset),
		focus: measureTextOffset(root, selection.focusNode, selection.focusOffset),
	};
}

/**
 * Which edge of the line a key goes to: Home and End, or ⌘← and ⌘→ on a Mac,
 * with Shift to select there; none for any other key.
 */
function lineKey(event: KeyboardEvent<HTMLElement>): "start" | "end" | undefined {
	if (event.altKey || event.ctrlKey) return undefined;
	if (event.key === "Home" || (event.metaKey && event.key === "ArrowLeft")) return "start";
	if (event.key === "End" || (event.metaKey && event.key === "ArrowRight")) return "end";
	return undefined;
}

/** The start or end of the line of `text` that `offset` is on, as lines are broken in it. */
function lineEdge(text: string, offset: number, edge: "start" | "end"): number {
	if (edge === "start") return text.lastIndexOf("\n", offset - 1) + 1;
	const next = text.indexOf("\n", offset);
	return next === -1 ? text.length : next;
}
