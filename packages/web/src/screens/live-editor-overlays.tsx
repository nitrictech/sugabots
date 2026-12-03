import { TextSelection } from "@tiptap/pm/state";
import { type Editor, useEditorState } from "@tiptap/react";
import { cn } from "cn";
import {
	Bold,
	Check,
	ChevronDown,
	Italic,
	Link2,
	type LucideIcon,
	PenLine,
	Sparkles,
	Strikethrough,
	Underline,
} from "lucide-react";
import {
	type RefObject,
	useCallback,
	useContext,
	useEffect,
	useLayoutEffect,
	useState,
} from "react";
import { LAYOUT_NAMES } from "@/lib/deck.ts";
import { SuggestionAuthorName } from "@/lib/suggestion-author-name.ts";
import type { DesignChanges, PendingSuggestion } from "@/lib/suggestions.ts";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@/ui/dropdown-menu.tsx";
import { IconButton } from "@/ui/icon-button.tsx";
import { Tooltip } from "@/ui/tooltip.tsx";
import { FloatingMenu, MENU_GAP_PX, MenuDivider } from "./floating-menu.tsx";
import {
	BLOCK_KINDS,
	BlockHandle,
	BlockIcon,
	blockKindAt,
	SlashMenu,
	type TextKeys,
	TypedHint,
	turnInto,
} from "./LiveDocumentBlocks.tsx";
import { LinkBox } from "./live-document-text.tsx";
import { editTarget } from "./live-editor.tsx";

export function EditorOverlays({
	editor,
	page,
	slashKeys,
	editable,
	blockHandle,
}: {
	editor: Editor;
	page: RefObject<HTMLDivElement | null>;
	/** Where the menu of blocks puts its answer to keys, for the editor to ask first. */
	slashKeys: RefObject<TextKeys | undefined>;
	/** Whether the text can be edited here, which it can't once the editor has stopped. */
	editable: boolean;
	/**
	 * Whether a handle beside each block drags it elsewhere, and adds a block
	 * under it: on a document's page, but not on a deck's slide, where its box
	 * is what a member drags, and a second thing to drag beside it confuses.
	 */
	blockHandle: boolean;
}) {
	const [menuHeld, setMenuHeld] = useState(false);
	// Where the line starts that the + beside a block opened the menu of blocks on.
	const [blocksOfferedAt, setBlocksOfferedAt] = useState<number>();
	const endBlocksOffer = useCallback(() => setBlocksOfferedAt(undefined), []);
	const offer = useSelectionMenu(editor, page, {
		offered: editable,
		held: menuHeld,
	});
	return (
		<>
			{editable && blockHandle && <BlockHandle editor={editor} onOffer={setBlocksOfferedAt} />}
			{editable && (
				<SlashMenu
					editor={editor}
					page={page}
					keys={slashKeys}
					offeredAt={blocksOfferedAt}
					onOfferEnd={endBlocksOffer}
				/>
			)}
			{offer && <SelectionMenu editor={editor} at={offer} onHold={setMenuHeld} />}
		</>
	);
}

/**
 * A suggestion said in words, with undoing or accepting it: a `card` for the
 * margin beside the text, or a `bar` as wide as the text, which says whose
 * the suggestion is in its sentence. Where it goes is for its editor to say.
 */
export function SuggestionCard({
	suggestion,
	shape,
	onAccept,
	onUndo,
}: {
	suggestion: PendingSuggestion;
	shape: "card" | "bar";
	onAccept: () => void;
	onUndo: () => void;
}) {
	const authorName = useContext(SuggestionAuthorName)(suggestion.by);
	const mark = (
		<span className="grid size-7 shrink-0 place-items-center rounded-full bg-suggestion/15 text-suggestion">
			{suggestion.by?.kind === "bot" ? (
				<Sparkles aria-hidden size={14} />
			) : (
				<PenLine aria-hidden size={14} />
			)}
		</span>
	);
	const settle = (
		<>
			<button
				type="button"
				onClick={onUndo}
				className="focus-ring h-7 shrink-0 rounded-full border border-border-strong px-3 text-soft-foreground text-xs transition-colors hover:bg-hover"
			>
				Undo
			</button>
			<button
				type="button"
				onClick={onAccept}
				className="focus-ring h-7 shrink-0 rounded-full bg-suggestion px-3 font-medium text-primary-foreground text-xs transition-opacity hover:opacity-90"
			>
				Accept
			</button>
		</>
	);
	const label = `Suggestion from ${authorName}`;
	if (shape === "card") {
		return (
			// biome-ignore lint/a11y/useSemanticElements: a fieldset draws a border and legend this has no use for.
			<div
				role="group"
				aria-label={label}
				className="flex w-64 flex-col gap-2 rounded-xl border border-border-strong bg-panel p-3"
			>
				<div className="flex items-center gap-2">
					{mark}
					<span className="min-w-0 truncate font-medium text-foreground text-xs">{authorName}</span>
				</div>
				<p className="m-0 line-clamp-2 text-soft-foreground text-xs">{changeInWords(suggestion)}</p>
				<div className="flex justify-end gap-2">{settle}</div>
			</div>
		);
	}
	return (
		// biome-ignore lint/a11y/useSemanticElements: a fieldset draws a border and legend this has no use for.
		<div
			role="group"
			aria-label={label}
			className="flex items-center gap-2.5 rounded-xl border border-border-strong bg-panel py-2 pr-2 pl-2.5 shadow-popover"
		>
			{mark}
			<span className="min-w-0 flex-1 truncate text-soft-foreground text-xs">
				<span className="font-medium text-foreground">{authorName}</span>{" "}
				{lowerFirst(changeInWords(suggestion))}
			</span>
			{settle}
		</div>
	);
}

/**
 * What a suggestion would do, as sentences that follow whose it is: what it
 * does to a slide, or else to words and to how a deck looks. A new layout
 * moves, adds and removes a slide's boxes, which go without saying.
 */
function changeInWords({ removes, adds, slides, design }: PendingSuggestion): string {
	if (slides?.adds && slides.removes) return "Added and removed slides.";
	if (slides?.adds) return "Added a slide.";
	if (slides?.removes) return "Removed this slide.";
	if (slides?.layout) return `Changed the layout to ${LAYOUT_NAMES[slides.layout]}.`;
	const sentences = [wordsChangeInWords(removes, adds), design && designChangeInWords(design)];
	const said = sentences.filter((sentence) => typeof sentence === "string" && sentence !== "");
	return said.length > 0 ? said.join(" ") : "Changed the formatting.";
}

/** What a suggestion would do to words, as a sentence: `undefined` when it adds and removes none. */
function wordsChangeInWords(removes: string, adds: string): string | undefined {
	if (removes && adds) return `Changed “${removes}” to “${adds}”.`;
	if (adds) return `Added “${adds}”.`;
	if (removes) return `Removed “${removes}”.`;
	return undefined;
}

/**
 * What a suggestion would change of how a deck looks, as a sentence, such
 * as "Moved and restyled a box and changed a slide's background.".
 */
function designChangeInWords({ boxes, background, lines }: DesignChanges): string | undefined {
	const boxCounts = new Map<string, number>();
	for (const box of boxes) {
		const verbs = [
			box.moved && "moved",
			box.resized && "resized",
			box.restyled && "restyled",
		].filter((verb) => typeof verb === "string");
		const done = listInWords(verbs);
		if (done) boxCounts.set(done, (boxCounts.get(done) ?? 0) + 1);
	}
	const changes = [
		...[...boxCounts].map(([done, count]) => `${done} ${count === 1 ? "a box" : `${count} boxes`}`),
		...(background ? ["changed a slide's background"] : []),
		...(lines ? ["changed how text is aligned or spaced"] : []),
	];
	const sentence = listInWords(changes);
	return sentence && `${sentence.charAt(0).toUpperCase()}${sentence.slice(1)}.`;
}

/** `items` as a list in words: "a", "a and b", "a, b and c". */
function listInWords(items: readonly string[]): string {
	if (items.length <= 1) return items[0] ?? "";
	return `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

const lowerFirst = (sentence: string) => sentence.charAt(0).toLowerCase() + sentence.slice(1);

function SelectionMenu({
	editor,
	at,
	onHold,
}: {
	editor: Editor;
	/** Where in the window the menu's bottom left corner goes. */
	at: { top: number; left: number };
	/**
	 * Told to keep the menu up while the member is in a part of it that takes
	 * the focus from the text: the dropdown of kinds, or the box for a link.
	 */
	onHold: (held: boolean) => void;
}) {
	const [linking, setLinking] = useState(false);
	/** The selected text stays marked while the link is typed, when the selection itself is in the box. */
	function startLinking() {
		const { from, to } = editor.state.selection;
		editor.view.dispatch(editor.state.tr.setMeta(editTarget, { from, to }));
		onHold(true);
		setLinking(true);
	}
	function stopLinking() {
		editor.view.dispatch(editor.state.tr.setMeta(editTarget, null));
		setLinking(false);
		onHold(false);
		editor.commands.focus();
	}
	/** Links the selected text to `address`, or unlinks it with none. */
	function link(address: string | undefined) {
		const selected = editor.chain().focus().extendMarkRange("link");
		(address ? selected.setLink({ href: address }) : selected.unsetLink()).run();
	}
	const linkedTo: unknown = editor.getAttributes("link").href;

	// Starts over the selection's first word.
	return (
		<FloatingMenu at={at} label="Selected text">
			{linking ? (
				<LinkBox
					address={typeof linkedTo === "string" ? linkedTo : ""}
					onApply={link}
					onDone={stopLinking}
				/>
			) : (
				<>
					<BlockKindPicker editor={editor} onOpenChange={onHold} />
					<MenuDivider />
					<FormatButton editor={editor} label="Bold" Icon={Bold} mark="bold" />
					<FormatButton editor={editor} label="Italic" Icon={Italic} mark="italic" />
					<FormatButton editor={editor} label="Underline" Icon={Underline} mark="underline" />
					<FormatButton editor={editor} label="Strikethrough" Icon={Strikethrough} mark="strike" />
					<MenuDivider />
					<LinkButton editor={editor} onClick={startLinking} />
				</>
			)}
		</FloatingMenu>
	);
}

/** Opens the box for a link, lit while the selected text is one. */
function LinkButton({ editor, onClick }: { editor: Editor; onClick: () => void }) {
	const linked = useEditorState({
		editor,
		selector: ({ editor: current }) => current.isActive("link"),
	});
	return (
		<IconButton
			label="Link"
			side="top"
			aria-pressed={linked}
			onClick={onClick}
			className={cn(linked && "bg-hover-strong text-foreground")}
		>
			<Link2 aria-hidden />
		</IconButton>
	);
}

/** Says what kind of block the selected text is, by its icon and name, and turns it into another. */
function BlockKindPicker({
	editor,
	onOpenChange,
}: {
	editor: Editor;
	onOpenChange: (open: boolean) => void;
}) {
	const current = useEditorState({
		editor,
		selector: ({ editor: now }) => blockKindAt(now),
	});
	const shown = BLOCK_KINDS.find(({ kind }) => kind === current) ?? BLOCK_KINDS[0];
	return (
		<DropdownMenu onOpenChange={onOpenChange}>
			<Tooltip side="top" label="Text style">
				<DropdownMenuTrigger
					aria-label={`Text style, now ${shown.label}`}
					className="focus-ring flex h-6 items-center gap-1.5 rounded-md pr-1 pl-1.5 text-foreground text-xs transition-colors hover:bg-hover data-popup-open:bg-hover"
				>
					<shown.Icon aria-hidden size={14} className="text-muted-foreground" />
					{shown.label}
					<ChevronDown aria-hidden size={12} className="text-subtle-foreground" />
				</DropdownMenuTrigger>
			</Tooltip>
			<DropdownMenuContent align="start" className="min-w-56">
				<p className="m-0 px-2.5 pt-2 pb-1 text-muted-foreground text-xs">Turn into</p>
				{BLOCK_KINDS.map(({ kind, label, Icon, typed }) => (
					<DropdownMenuItem key={kind} onClick={() => turnInto(editor, kind)}>
						<BlockIcon Icon={Icon} />
						<span className="flex-1">{label}</span>
						<TypedHint typed={typed} />
						<Check aria-hidden className={kind === current ? "text-suggestion" : "invisible"} />
					</DropdownMenuItem>
				))}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

/** A way of marking the selected text, such as bold, lit while the text is marked so. */
function FormatButton({
	editor,
	label,
	Icon,
	mark,
}: {
	editor: Editor;
	label: string;
	Icon: LucideIcon;
	mark: "bold" | "italic" | "underline" | "strike";
}) {
	const active = useEditorState({
		editor,
		selector: ({ editor: current }) => current.isActive(mark),
	});
	const toggle = () => editor.chain().focus().toggleMark(mark).run();
	return (
		<IconButton
			label={label}
			side="top"
			aria-pressed={active}
			onClick={toggle}
			className={cn(active && "bg-hover-strong text-foreground")}
		>
			<Icon aria-hidden />
		</IconButton>
	);
}

/**
 * Where the menu for the selected text goes, once the member has finished
 * selecting it, while `offered` is true. While `held`, it stays where it is:
 * a dropdown opened from the menu takes the focus, which would otherwise
 * read as the member having left the text.
 */
function useSelectionMenu(
	editor: Editor,
	page: RefObject<HTMLDivElement | null>,
	{ offered, held }: { offered: boolean; held: boolean },
) {
	const selected = useEditorState({
		editor,
		selector: ({ editor: current }) => {
			if (!current.isFocused || current.state.selection.empty) return null;
			// A block picked up by its handle is selected too, and is being moved, not formatted.
			if (!(current.state.selection instanceof TextSelection)) return null;
			const { from, to } = current.state.selection;
			return { from, to };
		},
		equalityFn: (before, after) => before?.from === after?.from && before?.to === after?.to,
	});
	// A menu that followed the pointer while it dragged out a selection would sit under it.
	// Only a press on the text counts: one on the menu itself is a click on one of its actions.
	const [dragging, setDragging] = useState(false);
	useEffect(() => {
		const text = editor.view.dom;
		const down = () => setDragging(true);
		const up = () => setDragging(false);
		text.addEventListener("pointerdown", down);
		window.addEventListener("pointerup", up);
		return () => {
			text.removeEventListener("pointerdown", down);
			window.removeEventListener("pointerup", up);
		};
	}, [editor]);
	const [offer, setOffer] = useState<{ top: number; left: number }>();
	const place = useCallback(() => {
		const element = page.current;
		if (held) return;
		if (!element || !selected || dragging || !offered) return setOffer(undefined);
		const pageArea = element.getBoundingClientRect();
		const start = editor.view.coordsAtPos(selected.from);
		// Scrolled out of sight, the selection has nowhere to show a menu.
		if (start.top < pageArea.top || start.top > pageArea.bottom) return setOffer(undefined);
		setOffer({ top: start.top - MENU_GAP_PX, left: start.left });
	}, [editor, page, selected, dragging, offered, held]);
	useLayoutEffect(place, [place]);
	// The menu sits in the window, so it is placed again whenever the text moves under it.
	useEffect(() => {
		const element = page.current;
		if (!element) return;
		element.addEventListener("scroll", place);
		window.addEventListener("resize", place);
		return () => {
			element.removeEventListener("scroll", place);
			window.removeEventListener("resize", place);
		};
	}, [page, place]);
	return offer;
}
