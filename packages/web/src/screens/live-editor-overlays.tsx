import type { HocuspocusProvider } from "@hocuspocus/provider";
import {
	type Bot,
	FILE_EDIT_TOOL,
	type FileAuthor,
	type ListedChat,
	MESSAGE_MAX_LENGTH,
} from "@sugabots/contracts";
import { revertingSuggestions } from "@sugabots/contracts/live-document-text";
import { SLIDE, SLIDE_BOX, SPEAKER_NOTES } from "@sugabots/contracts/live-slides";
import { useQuery } from "@tanstack/react-query";
import type { Node, ResolvedPos } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";
import { type Editor, useEditorState } from "@tiptap/react";
import {
	absolutePositionToRelativePosition,
	type ProsemirrorBinding,
	relativePositionToAbsolutePosition,
	ySyncPluginKey,
} from "@tiptap/y-tiptap";
import { cn } from "cn";
import {
	ArrowUp,
	Bold,
	Check,
	ChevronDown,
	Italic,
	Link2,
	type LucideIcon,
	PenLine,
	Strikethrough,
	Underline,
	X,
} from "lucide-react";
import {
	type RefObject,
	useCallback,
	useContext,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { v4 as uuidv4 } from "uuid";
import { compareRelativePositions, type RelativePosition } from "yjs";
import { chatQuery } from "@/lib/chat-query.ts";
import { LAYOUT_NAMES } from "@/lib/deck.ts";
import { SuggestionAuthor } from "@/lib/suggestion-author.ts";
import type { DesignChanges, PendingSuggestion } from "@/lib/suggestions.ts";
import { BotAvatar } from "@/shell/Bot.tsx";
import { StageFullScreen } from "@/shell/stage-full-screen.ts";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
	MENU_GROUP_LABEL,
} from "@/ui/dropdown-menu.tsx";
import { IconButton } from "@/ui/icon-button.tsx";
import { SectionLabel } from "@/ui/section-label.tsx";
import { Tooltip } from "@/ui/tooltip.tsx";
import { useEditSubmissions } from "./edit-submissions.ts";
import { FloatingMenu, MENU_GAP_PX, MenuDivider } from "./floating-menu.tsx";
import {
	BLOCK_KINDS,
	BlockHandle,
	BlockIcon,
	blockKindAt,
	type Range,
	SlashMenu,
	type TextKeys,
	TypedHint,
	turnInto,
} from "./LiveDocumentBlocks.tsx";
import { LinkBox } from "./live-document-text.tsx";
import { editTarget } from "./live-editor.tsx";
import { anyoneTyping, type Typer, TypingIndicator } from "./TypingIndicator.tsx";

/*
 * What floats over a live editor's text, the same in a document and in a
 * deck: the menu of blocks, the menu for selected text, asking a bot for an
 * edit, and the card a suggestion is settled from; and on a document's page,
 * the handle beside a block.
 */

type BotIdentity = Pick<Bot, "id" | "name" | "color" | "eyes" | "shape">;

/** The bot answering edits, and where the editor sends them. */
export type AskedBot = BotIdentity & {
	/** Shown in the message when addressing the file's creator. Routing uses the bot ID. */
	handle: string | undefined;
	chatId: string | null;
	chats?: readonly ListedChat[];
	projectName?: string;
	onPosted?: (chatId: string) => void;
	/** Whether the chat is on screen, where it says how requests are going; the page says so while it is not. */
	chatOpen?: boolean;
	/**
	 * The bots writing a reply in the chat, which the page says while the chat
	 * is not on screen. Members typing there are left to the chat: on the page,
	 * a member said to be typing would read as typing in the file.
	 */
	botsTyping?: readonly Typer[];
};

/**
 * Who a member's edit request goes to, for a file made in the chat
 * `chatId`, and where it is posted: in that chat, a run's among them, where
 * the bot answering has the run's own work to go on. The bot that made the file is
 * mentioned while it is one of the project's bots. Otherwise nobody is, and
 * the project's lead bot answers, as the floor has it. `undefined` until the
 * chat is read, or with no bot to answer.
 */
export function useAskedBot({
	chatId,
	madeBy,
	leadBot,
}: {
	chatId: string | undefined;
	madeBy: FileAuthor;
	leadBot: BotIdentity | undefined;
}): (AskedBot & { rootChatId: string }) | undefined {
	const { data } = useQuery(chatQuery(chatId));
	// A system bot's chat, which belongs to no project's chats, takes no requests.
	if (!data || data.chat.rootChatId === null) return undefined;
	const postedIn = { chatId: data.chat.id, rootChatId: data.chat.rootChatId };
	const maker =
		madeBy && "botId" in madeBy && data.projectBots.find((bot) => bot.id === madeBy.botId);
	if (maker) return { ...maker, ...postedIn };
	return leadBot && { ...leadBot, handle: undefined, ...postedIn };
}

/**
 * The text a request is about, with where it sits in the document, for the
 * bot to find it by. A request made on an empty line is about no text: it
 * asks for something to be written there.
 */
interface AskedAbout {
	/** The words the member selected, or none on an empty line. */
	selected: string;
	/** The whole of the paragraphs those words are in. */
	passage: string;
	/** The nearest heading above them, if the document has one there, or the slide does in a deck. */
	heading: string | undefined;
	/** The block before theirs, if there is one: where new writing goes after. */
	before: string | undefined;
	/** In a deck, the slide they are on, by its number from 1. */
	slide?: number;
}

/** What a member asked for, and the text it is about. */
export interface Asked extends AskedAbout {
	instruction: string;
}

interface EditRequestDraft {
	instruction: string;
	chosenChat: string | null | undefined;
}

/** The box open for an instruction: what it is about, and where on the page it sits. */
export interface Asking {
	at: { top: number; left: number };
	target:
		| { line: RelativePosition }
		| {
				first: RelativePosition;
				last: RelativePosition;
				characterBetweenBlocks?: RelativePosition | null;
		  };
}

/**
 * What floats over the text on `page`, the element that scrolls it. While
 * `asking` is set the box for asking `bot` for an edit is open; the editor
 * holds it, as the text makes way for it. A request sent goes to the chat,
 * which says how it is going; while the chat is not on screen, the foot of
 * the page says it instead.
 */
export function EditorOverlays({
	editor,
	provider,
	page,
	slashKeys,
	editable,
	bot,
	title,
	memberId,
	asking,
	onAskingChange,
	blockHandle,
}: {
	editor: Editor;
	provider: HocuspocusProvider;
	page: RefObject<HTMLDivElement | null>;
	/** Where the menu of blocks puts its answer to keys, for the editor to ask first. */
	slashKeys: RefObject<TextKeys | undefined>;
	/** Whether the text can be edited here, which it can't once the editor has stopped. */
	editable: boolean;
	/** The bot members here can ask for edits, if there is one. */
	bot: AskedBot | undefined;
	title: string;
	memberId: string;
	asking: Asking | undefined;
	onAskingChange: (asking: Asking | undefined) => void;
	/**
	 * Whether a handle beside each block drags it elsewhere, and adds a block
	 * under it: on a document's page, but not on a deck's slide, where its box
	 * is what a member drags, and a second thing to drag beside it confuses.
	 */
	blockHandle: boolean;
}) {
	const fullScreen = useContext(StageFullScreen);
	const fileId = provider.configuration.name;
	const submissions = useEditSubmissions(fileId, memberId, bot?.onPosted);
	const [draftForReselection, setDraftForReselection] = useState<EditRequestDraft>();
	useEffect(() => {
		if (asking) return;
		editor.view.dispatch(editor.state.tr.setMeta(editTarget, null));
	}, [editor, asking]);
	const [menuHeld, setMenuHeld] = useState(false);
	// Where the line starts that the + beside a block opened the menu of blocks on.
	const [blocksOfferedAt, setBlocksOfferedAt] = useState<number>();
	const endBlocksOffer = useCallback(() => setBlocksOfferedAt(undefined), []);
	const offer = useSelectionMenu(editor, page, {
		offered: editable && asking === undefined,
		held: menuHeld,
	});
	function openAskBox({ from, to }: Range, top: number, left: number) {
		const binding = ySyncPluginKey.getState(editor.state)?.binding;
		if (!binding) return;
		const roomAcross = (page.current?.clientWidth ?? 0) - ASK_BOX_WIDTH_PX - ASK_BOX_MARGIN_PX;
		onAskingChange({
			target: followEditTarget(editor.state.doc, { from, to }, binding),
			at: { top, left: Math.max(ASK_BOX_MARGIN_PX, Math.min(left, roomAcross)) },
		});
	}
	/** Opens the box under the selected text, which stays marked while the box is open. */
	function startAsking() {
		const selection = editor.state.selection;
		if (!offer || !(selection instanceof TextSelection) || selection.empty) return;
		editor.view.dispatch(editor.state.tr.setMeta(editTarget, selection));
		openAskBox(selection, offer.below, offer.left);
	}
	/** Opens the box under the empty line the caret is on, for something to be written there. */
	function startAskingToWrite() {
		const element = page.current;
		if (!element) return;
		const { from } = editor.state.selection;
		const pageArea = element.getBoundingClientRect();
		const line = editor.view.coordsAtPos(from);
		openAskBox(
			{ from, to: from },
			line.bottom - pageArea.top + element.scrollTop + EDIT_OFFER_GAP_PX,
			line.left - pageArea.left,
		);
	}
	function stopAsking(draft?: EditRequestDraft) {
		setDraftForReselection(draft);
		editor.view.dispatch(editor.state.tr.setMeta(editTarget, null));
		onAskingChange(undefined);
	}
	function ask(bot: AskedBot, chatId: string | null, instruction: string): string | undefined {
		if (!asking) return undefined;
		const about = currentPassage(editor, asking.target);
		if (typeof about === "string") return about;
		const message = editRequestMessage({ id: fileId, title }, bot, { ...about, instruction });
		if (!message) return "Shorten your selection or instruction and try again.";
		void submissions.send({ chatId, botId: bot.id, retryKey: uuidv4(), message, instruction });
		stopAsking();
		return undefined;
	}
	return (
		<>
			{editable && blockHandle && <BlockHandle editor={editor} onOffer={setBlocksOfferedAt} />}
			{!asking && editable && (
				<SlashMenu
					editor={editor}
					page={page}
					keys={slashKeys}
					offeredAt={blocksOfferedAt}
					onOfferEnd={endBlocksOffer}
					writeWith={bot ? { bot, onStart: startAskingToWrite } : undefined}
				/>
			)}
			{offer && (
				<SelectionMenu
					editor={editor}
					at={offer.menu}
					editWith={bot ? { bot, onStart: startAsking } : undefined}
					onHold={setMenuHeld}
				/>
			)}
			{editable && asking && bot && (
				<AskBox
					startingChat={submissions.startingChat}
					draft={draftForReselection}
					at={asking.at}
					bot={bot}
					writing={"line" in asking.target}
					onAsk={(chatId, instruction) => ask(bot, chatId, instruction)}
					onCancel={() => {
						stopAsking();
						editor.commands.focus();
					}}
					onClickAway={(target, draft) =>
						stopAsking(editor.view.dom.contains(target) ? draft : undefined)
					}
				/>
			)}
			{(!bot?.chatOpen || fullScreen) && (
				<div className="sticky bottom-2 z-10 flex w-fit max-w-full flex-col gap-1">
					<EditSubmissionStatus submissions={submissions} />
					{bot?.botsTyping && anyoneTyping(bot.botsTyping) && (
						<TypingIndicator
							typers={bot.botsTyping}
							className="h-auto rounded-md border border-border bg-panel p-2 shadow-popover"
						/>
					)}
				</div>
			)}
		</>
	);
}

export function EditSubmissionStatus({
	submissions,
}: {
	submissions: ReturnType<typeof useEditSubmissions>;
}) {
	return submissions.entries.map(({ payload, error, needsAttachments }) => (
		<div
			key={payload.retryKey}
			className="flex items-center gap-2 rounded-md border border-border bg-panel p-2 text-xs shadow-popover"
		>
			<span className="max-w-48 truncate" title={payload.instruction}>
				{payload.instruction}
			</span>
			{error === undefined ? (
				"Sending…"
			) : (
				<>
					<span role="alert">{error}</span>
					{!needsAttachments && (
						<button
							type="button"
							className="focus-ring underline"
							onClick={() => submissions.send(payload)}
							disabled={payload.chatId === null && submissions.startingChat}
						>
							Retry
						</button>
					)}
					<IconButton label="Dismiss" onClick={() => submissions.dismiss(payload.retryKey)}>
						<X aria-hidden />
					</IconButton>
				</>
			)}
		</div>
	));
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
	const { name: authorName, avatar } = useContext(SuggestionAuthor)(suggestion.by);
	const mark = (
		<span className="grid size-7 shrink-0 place-items-center rounded-full bg-suggestion/15 text-suggestion">
			{avatar ? <BotAvatar {...avatar} size={16} /> : <PenLine aria-hidden size={14} />}
		</span>
	);
	const settle = <SettleButtons onAccept={onAccept} onUndo={onUndo} />;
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
				<SuggestionSentence suggestion={suggestion} authorName={authorName} />
			</span>
			{settle}
		</div>
	);
}

/** Undoing or accepting a suggestion, the same wherever it is offered. */
export function SettleButtons({ onAccept, onUndo }: { onAccept: () => void; onUndo: () => void }) {
	return (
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
}

/** A suggestion as a sentence that starts with whose it is, such as "Growth Desk added “Q4”.". */
export function SuggestionSentence({
	suggestion,
	authorName,
}: {
	suggestion: PendingSuggestion;
	authorName: string;
}) {
	return (
		<>
			<span className="font-medium text-foreground">{authorName}</span>{" "}
			{lowerFirst(changeInWords(suggestion))}
		</>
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
	if (slides?.skipped === true) return "Skipped this slide when presenting.";
	if (slides?.skipped === false) return "Stopped skipping this slide when presenting.";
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

/**
 * What can be done to the selected text, floating just above it: asking a
 * bot to change it, and formatting it. Nothing shows until text is selected,
 * so the page stays clear while the member writes.
 */
function SelectionMenu({
	editor,
	at,
	editWith,
	onHold,
}: {
	editor: Editor;
	/** Where in the window the menu's bottom left corner goes. */
	at: { top: number; left: number };
	/** The bot that can be asked to change the selected text, and how to start asking it. Without it, there is none. */
	editWith: { bot: BotIdentity; onStart: () => void } | undefined;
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
					{editWith && (
						<>
							<Tooltip side="top" label={`Ask ${editWith.bot.name}`}>
								<button
									type="button"
									onClick={editWith.onStart}
									className="focus-ring flex h-6 items-center gap-1.5 rounded-md px-2 font-medium text-suggestion text-xs transition-colors hover:bg-hover"
								>
									<BotAvatar {...editWith.bot} size={14} />
									Edit with bot
								</button>
							</Tooltip>
							<MenuDivider />
						</>
					)}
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
				<SectionLabel render={<p />} className={MENU_GROUP_LABEL}>
					Turn into
				</SectionLabel>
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

function followEditTarget(
	document: Node,
	{ from, to }: Range,
	binding: ProsemirrorBinding,
): Asking["target"] {
	const relative = (pos: number) =>
		absolutePositionToRelativePosition(pos, binding.type, binding.mapping);
	if (from === to) return { line: relative(from) };
	// A shared text position follows the character to its left, so take the first character from inside the selection.
	const ends = { first: relative(from + 1), last: relative(to) };
	if (document.resolve(from).nodeAfter?.isText || document.resolve(to).nodeBefore?.isText)
		return ends;
	// Both ends can sit on block boundaries that survive a replacement of all the words between them.
	let characterBetweenBlocks: RelativePosition | null = null;
	document.nodesBetween(from, to, (node, pos) => {
		if (characterBetweenBlocks === null && node.isText) characterBetweenBlocks = relative(pos + 1);
		return characterBetweenBlocks === null;
	});
	return { ...ends, characterBetweenBlocks };
}

function currentPassage(editor: Editor, target: Asking["target"]): AskedAbout | string {
	const binding = ySyncPluginKey.getState(editor.state)?.binding;
	if (!binding) return "Reconnect to the file and try again.";
	const locate = (position: RelativePosition) => {
		const { doc, type, mapping } = binding;
		const absolute = relativePositionToAbsolutePosition(doc, type, position, mapping);
		// Yjs can resolve a deleted character to its former neighbour. Check that it is still the same character.
		if (absolute === null) return null;
		const current = absolutePositionToRelativePosition(absolute, type, mapping);
		return compareRelativePositions(position, current) ? absolute : null;
	};
	const accepted = revertingSuggestions(editor.state.doc);
	if ("line" in target) {
		const changed = "The empty line changed. Choose an empty line and try again.";
		const position = locate(target.line);
		if (position === null) return changed;
		const mapped = accepted.mapping.mapResult(position);
		const line = accepted.doc.resolve(mapped.pos).parent;
		if (mapped.deletedAcross || !line.isTextblock || line.content.size > 0) return changed;
		return askedAbout(accepted.doc, { from: mapped.pos, to: mapped.pos });
	}
	const first = locate(target.first);
	const last = locate(target.last);
	const selectAcceptedText = "Select accepted text or accept the suggestion and try again.";
	if (target.characterBetweenBlocks === null) return selectAcceptedText;
	const inside = target.characterBetweenBlocks ? locate(target.characterBetweenBlocks) : first;
	if (first === null || last === null || inside === null || inside < first || inside > last) {
		return "The selection changed. Select the text again to ask for an edit.";
	}
	const from = accepted.mapping.map(first - 1, 1);
	const to = accepted.mapping.map(last, -1);
	if (from >= to) return selectAcceptedText;
	const selection = TextSelection.between(accepted.doc.resolve(from), accepted.doc.resolve(to));
	if (!(selection instanceof TextSelection)) return selectAcceptedText;
	const about = askedAbout(accepted.doc, selection);
	return about.selected ? about : selectAcceptedText;
}

function askedAbout(document: Node, { from, to }: Range): AskedAbout {
	const [start, end] = [document.resolve(from), document.resolve(to)];
	const selected = document.textBetween(from, to, "\n");
	const passage = document.textBetween(start.start(), end.end(), "\n");
	if (SLIDE in document.type.schema.nodes) return { selected, passage, ...whereOnSlide(start) };
	let heading: string | undefined;
	document.forEach((block, offset) => {
		if (offset <= from && block.type.name === "heading") heading = block.textContent;
	});
	const blockIndex = start.index(0);
	return {
		selected,
		passage,
		heading,
		before: blockIndex > 0 ? document.child(blockIndex - 1).textContent : undefined,
	};
}

/** The parts of a slide that hold its blocks: its boxes, and its notes. */
const SLIDE_REGIONS = new Set([SLIDE_BOX, SPEAKER_NOTES]);

/**
 * Where on a deck's slide `place` is, for a bot to find it by: the slide's
 * number, the nearest heading above it on the slide, and the block before
 * its own in the part of the slide it is in.
 */
function whereOnSlide(place: ResolvedPos): Pick<AskedAbout, "heading" | "before" | "slide"> {
	let regionDepth = place.depth;
	while (regionDepth > 1 && !SLIDE_REGIONS.has(place.node(regionDepth).type.name)) regionDepth--;
	const blockIndex = place.index(regionDepth);
	const slideStart = place.start(1);
	let heading: string | undefined;
	place.node(1).descendants((node, offset) => {
		if (slideStart + offset <= place.pos && node.type.name === "heading") {
			heading = node.textContent;
		}
		return !node.isTextblock;
	});
	return {
		heading,
		before: blockIndex > 0 ? place.node(regionDepth).child(blockIndex - 1).textContent : undefined,
		slide: place.index(0) + 1,
	};
}

/** Where on the page the selection menu and the box for a request go. */
interface SelectionMenuAt {
	/** Where the menu goes in the window: just above the start of the selection. */
	menu: { top: number; left: number };
	/** The bottom of the selection's last line, down the page. */
	below: number;
	/** The start of the selection, across the page. */
	left: number;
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
): SelectionMenuAt | undefined {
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
	const [offer, setOffer] = useState<SelectionMenuAt>();
	const place = useCallback(() => {
		const element = page.current;
		if (held) return;
		if (!element || !selected || dragging || !offered) return setOffer(undefined);
		const pageArea = element.getBoundingClientRect();
		const [start, end] = [
			editor.view.coordsAtPos(selected.from),
			editor.view.coordsAtPos(selected.to),
		];
		// Scrolled out of sight, the selection has nowhere to show a menu.
		if (start.top < pageArea.top || start.top > pageArea.bottom) return setOffer(undefined);
		setOffer({
			menu: { top: start.top - MENU_GAP_PX, left: start.left },
			below: end.bottom - pageArea.top + element.scrollTop + EDIT_OFFER_GAP_PX,
			left: start.left - pageArea.left,
		});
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

/** The space between the text and the box below it, or a suggestion's card above or below it. */
export const EDIT_OFFER_GAP_PX = 6;

function FileChatDestination({
	chats,
	chatId,
	onChange,
}: {
	chats: readonly ListedChat[];
	chatId: string | null;
	onChange: (id: string | null) => void;
}) {
	if (!chats.length && !chatId) return null;
	return (
		<label className="flex items-center gap-2 border-border border-b px-3 py-2 text-muted-foreground text-xs">
			Post in
			<select
				className="focus-ring h-7 min-w-0 flex-1 rounded-md border border-border bg-card px-2 text-foreground"
				value={chatId ?? ""}
				onChange={(event) => onChange(event.target.value || null)}
			>
				<option value="">New project chat</option>
				{chatId && !chats.some(({ chat }) => chat.id === chatId) && (
					<option value={chatId}>Current chat</option>
				)}
				{chats.map(({ chat }) => (
					<option key={chat.id} value={chat.id}>
						{chat.title}
					</option>
				))}
			</select>
		</label>
	);
}

/**
 * Where a member tells the bot what to change, under the text they selected,
 * or what to write, under the empty line they are on. What the bot does comes
 * back into the document as a suggestion.
 */
function AskBox({
	startingChat,
	draft,
	at,
	bot,
	writing,
	onAsk,
	onCancel,
	onClickAway,
}: {
	startingChat: boolean;
	draft: EditRequestDraft | undefined;
	at: { top: number; left: number };
	bot: AskedBot;
	/** Asked from an empty line, for something to be written there, and not about selected text. */
	writing: boolean;
	onAsk: (chatId: string | null, instruction: string) => string | undefined;
	/** The member pressed Escape in the box, and goes back to the text. */
	onCancel: () => void;
	/** The member pressed somewhere else, which is where they are now. */
	onClickAway: (target: Element, retry: EditRequestDraft | undefined) => void;
}) {
	const [instruction, setInstruction] = useState(draft?.instruction ?? "");
	const [notSent, setNotSent] = useState<string>();
	const [chosenChat, selectChat] = useState(draft?.chosenChat);
	const chatId = chosenChat === undefined ? bot.chatId : chosenChat;
	const unsendable = instruction.trim() === "" || (chatId === null && startingChat);
	// The member clicked to open this box, so typing goes here.
	const field = useRef<HTMLTextAreaElement>(null);
	useEffect(() => field.current?.focus(), []);
	const box = useRef<HTMLDivElement>(null);
	useEffect(() => {
		const pressed = (event: PointerEvent) => {
			if (event.target instanceof Element && !box.current?.contains(event.target)) {
				onClickAway(event.target, notSent ? { instruction, chosenChat } : undefined);
			}
		};
		document.addEventListener("pointerdown", pressed);
		return () => document.removeEventListener("pointerdown", pressed);
	}, [onClickAway, notSent, instruction, chosenChat]);
	function send() {
		if (!unsendable) setNotSent(onAsk(chatId, instruction.trim()));
	}
	return (
		<div
			ref={box}
			style={at}
			className="focus-ring-within absolute z-10 flex w-80 max-w-full flex-col rounded-xl border border-border-strong bg-panel shadow-popover"
		>
			{bot.chats && <FileChatDestination chats={bot.chats} chatId={chatId} onChange={selectChat} />}
			{chatId === null && bot.projectName && (
				<p className="m-0 border-border border-b px-3 py-2 text-muted-foreground text-xs">
					Sending starts a chat in {bot.projectName}.
				</p>
			)}
			<div className="flex items-end gap-2 py-1.5 pr-1.5 pl-2.5">
				<span className="grid size-7 shrink-0 place-items-center">
					<BotAvatar {...bot} size={16} />
				</span>
				<textarea
					ref={field}
					rows={1}
					aria-label={`What ${bot.name} should ${writing ? "write" : "change"}`}
					placeholder={`Tell ${bot.name} what to ${writing ? "write" : "change"}`}
					value={instruction}
					onChange={(event) => setInstruction(event.target.value)}
					onKeyDown={(event) => {
						if (event.key === "Escape") {
							event.preventDefault();
							event.stopPropagation();
							onCancel();
						}
						if (event.key === "Enter" && !event.shiftKey) {
							event.preventDefault();
							send();
						}
					}}
					className="field-sizing-content max-h-40 min-w-0 flex-1 resize-none bg-transparent py-1 text-foreground text-sm outline-none placeholder:text-subtle-foreground"
				/>
				<button
					type="button"
					aria-label={chatId === null ? "Start chat and send" : "Send"}
					disabled={unsendable}
					onClick={send}
					className="focus-ring grid size-7 shrink-0 place-items-center rounded-full bg-suggestion text-primary-foreground transition-opacity hover:opacity-90 disabled:bg-chip-strong disabled:text-disabled-foreground"
				>
					<ArrowUp aria-hidden size={15} />
				</button>
			</div>
			{notSent && (
				<p role="alert" className="m-0 px-3 pb-2 text-destructive-text text-xs">
					{notSent}
				</p>
			)}
		</div>
	);
}

/** How wide the box is, as its `w-80`, and the least room it keeps from the page's edge. */
const ASK_BOX_WIDTH_PX = 320;
const ASK_BOX_MARGIN_PX = 16;

/**
 * An edit request as the bot reads it: the file, by its title and id; where
 * in it the request is about; the selected text or the empty line; what to
 * change; and how the change is shown.
 */
function editRequestMessage(
	file: { id: string; title: string },
	bot: AskedBot,
	asked: Asked,
): string | undefined {
	const noun = asked.slide === undefined ? "document" : "deck";
	const mention = bot.handle ? `@${bot.handle} ` : "";
	const requiredLength = asked.selected.length + asked.instruction.length;
	if (requiredLength > MESSAGE_MAX_LENGTH) return undefined;

	const compose = (includeContext: boolean) =>
		[
			`${mention}Please edit the ${noun} "${file.title}" (file ${file.id}).`,
			whereAsked(asked.slide, includeContext ? asked.heading : undefined),
			...(asked.selected === ""
				? whereToWrite(asked, includeContext)
				: whatToChange(asked, includeContext)),
			`Make the change with ${FILE_EDIT_TOOL}. It will be shown to me in the ${noun} as a suggestion to accept or undo.`,
		]
			.filter(Boolean)
			.join("\n\n");

	const context = asked.selected ? asked.passage : (asked.before ?? "");
	if (
		requiredLength +
			(context === asked.selected ? 0 : context.length) +
			(asked.heading?.length ?? 0) <=
		MESSAGE_MAX_LENGTH
	) {
		const full = compose(true);
		if (full.length <= MESSAGE_MAX_LENGTH) return full;
	}
	const compact = compose(false);
	return compact.length <= MESSAGE_MAX_LENGTH ? compact : undefined;
}

/** Where in the document or deck a request is about, as the bot reads it, if that says more than the text does. */
function whereAsked(slide: number | undefined, heading: string | undefined): string {
	const underHeading = heading ? `under the heading "${heading}"` : "";
	if (slide === undefined) return underHeading && `Where: ${underHeading}.`;
	return `Where: on slide ${slide}${underHeading && `, ${underHeading}`}.`;
}

/** A request about selected text, as the bot reads it. */
const whatToChange = (asked: Asked, includeContext: boolean) => [
	`The text I selected:\n\n${quoted(asked.selected)}`,
	!includeContext || asked.passage === asked.selected
		? ""
		: `The paragraph it is in:\n\n${quoted(asked.passage)}`,
	`What to change: ${asked.instruction}`,
];

/** A request made on an empty line, as the bot reads it: where the line is, and what to write on it. */
const whereToWrite = (asked: Asked, includeContext: boolean) => [
	asked.before
		? includeContext
			? `I am on an empty line right after this text:\n\n${quoted(asked.before)}`
			: "I am on an empty line."
		: `I am on an empty line at the start of the ${asked.slide === undefined ? "document" : "slide"}.`,
	`What to write there: ${asked.instruction}`,
];

/** Text as a markdown quote, line by line. */
const quoted = (text: string) => `> ${text.replaceAll("\n", "\n> ")}`;
