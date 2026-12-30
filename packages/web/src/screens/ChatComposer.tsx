import { ArrowUp, AtSign, Paperclip, Plus, Plus20, Square12, Trash } from "@nitric/suga-icons";
import {
	type BotParticipant,
	canStartMention,
	MAX_ATTACHMENTS_PER_MESSAGE,
	MESSAGE_MAX_LENGTH,
	type MessageReplyTo,
	messageAuthorName,
} from "@sugabots/contracts";
import { type Emoji, emojiNamed, findByShortcode } from "@sugabots/emoji";
import { cn } from "cn";
import {
	type KeyboardEvent,
	type ReactNode,
	type RefObject,
	useEffect,
	useId,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import {
	type ComposerAttachment,
	type ComposerAttachments,
	canSend,
	sendReadiness,
} from "@/lib/composer-attachments.ts";
import { useAvailableEmoji } from "@/lib/emoji.ts";
import { matchesMedia, REDUCED_MOTION } from "@/lib/media.ts";
import { formatCount } from "@/lib/name-list.ts";
import { rememberEmoji } from "@/lib/recent-emoji.ts";
import { Button } from "@/ui/primitives/button.tsx";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@/ui/primitives/dropdown-menu.tsx";
import { IconButton } from "@/ui/primitives/icon-button.tsx";
import { Input } from "@/ui/primitives/input.tsx";
import { Row } from "@/ui/primitives/layout.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/primitives/tooltip.tsx";
import { Text } from "@/ui/primitives/typography.tsx";
import { AttachmentTray, LeftOutNote } from "./ComposerAttachments.tsx";
import { MentionEditor, type MentionEditorHandle } from "./MentionEditor.tsx";
import { MentionChip, type MentionTarget, mentionTargetKey } from "./mentions.tsx";
import { ParticipantAvatar } from "./ParticipantAvatar.tsx";

/**
 * Whether the draft has run past a line, so it takes the whole width over its
 * buttons. Both ways it is the same test, the words'
 * width against the room the draft has beside the buttons, so it wraps and
 * unwraps at the same letter. A line break always wraps it.
 */
function useDraftWrapped(box: RefObject<HTMLDivElement | null>, value: string): boolean {
	const [wrapped, setWrapped] = useState(false);
	// Measured while it is beside the buttons, as it is wider once wrapped.
	const roomBeside = useRef<number>(undefined);
	useLayoutEffect(() => {
		const element = box.current;
		if (!element) return;
		const draft = element.querySelector("[contenteditable]");
		if (!wrapped && draft) roomBeside.current = draft.clientWidth;
		const room = roomBeside.current;
		const runsOver =
			value.includes("\n") ||
			(value !== "" && room !== undefined && textWidthIn(element, value) > room);
		setWrapped(runsOver);
	}, [box, value, wrapped]);
	return wrapped;
}

/** How the composer moves between one line and a wrapped draft. */
const RELAYOUT = { duration: 200, easing: "cubic-bezier(0.2, 0.6, 0.2, 1)" } as const;

/**
 * Moves the composer between one line and a wrapped draft rather than jumping:
 * its height eases to the new one, so it grows up from its foot, where + and
 * Send stay put, and the draft glides to where it now starts. A switch made
 * before the last has finished takes over from it, rather than adding to it.
 */
function useAnimatedRelayout(
	box: RefObject<HTMLDivElement | null>,
	draft: RefObject<HTMLDivElement | null>,
	wrapped: boolean,
) {
	// Measured from layout alone (offsets ignore a glide in progress), so switches can't add up.
	const before = useRef<{ height: number; draftLeft: number }>(undefined);
	const running = useRef<Animation[]>([]);
	// Declared first, so it reads where things were before this render's layout is recorded below.
	// biome-ignore lint/correctness/useExhaustiveDependencies: runs when the layout changes, not as each letter is typed; the refs are read as they stand then.
	useLayoutEffect(() => {
		const element = box.current;
		const draftElement = draft.current;
		const was = before.current;
		if (!element || !draftElement || !was) return;
		// Midway through the last switch, this one starts from where things are on screen.
		const midway = running.current.some((animation) => animation.playState === "running");
		const shownHeight = element.getBoundingClientRect().height;
		const shownDraftLeft = draftElement.getBoundingClientRect().left;
		for (const animation of running.current) animation.cancel();
		running.current = [];
		// Still under reduced motion, and where nothing animates, as in a test's DOM.
		const still = typeof element.animate !== "function" || matchesMedia(REDUCED_MOTION);
		if (still) return;
		const fromHeight = midway ? shownHeight : was.height;
		const shift = midway
			? shownDraftLeft - draftElement.getBoundingClientRect().left
			: was.draftLeft - draftElement.offsetLeft;
		running.current = [
			element.animate(
				[{ height: `${fromHeight}px` }, { height: `${element.offsetHeight}px` }],
				RELAYOUT,
			),
			draftElement.animate(
				[{ transform: `translateX(${shift}px)` }, { transform: "none" }],
				RELAYOUT,
			),
		];
	}, [wrapped]);
	useLayoutEffect(() => {
		const element = box.current;
		const draftElement = draft.current;
		if (!element || !draftElement) return;
		before.current = { height: element.offsetHeight, draftLeft: draftElement.offsetLeft };
	});
}

/** How wide `text` is on one line in the font of the draft inside `box`. */
function textWidthIn(box: HTMLElement, text: string): number {
	const draft = box.querySelector("[contenteditable]") ?? box;
	const context = document.createElement("canvas").getContext("2d");
	if (!context) return Number.POSITIVE_INFINITY;
	context.font = getComputedStyle(draft).font;
	return context.measureText(text).width;
}

interface Interrupt {
	pending: boolean;
	replies: readonly { id: string; label: string }[];
	onInterrupt: (turnId: string) => void;
}

/** Offer each request separately so stopping it leaves unrelated work alone. */
function InterruptButton({ pending, replies, onInterrupt }: Interrupt) {
	const [first] = replies;
	if (!first) return null;
	const multiple = replies.length > 1;
	const button = (
		<IconButton
			label={multiple ? "Interrupt a reply" : "Interrupt reply"}
			size="icon"
			variant="destructive"
			side="top"
			className="order-4 ml-auto shrink-0 max-md:order-3"
			disabled={pending}
			render={multiple ? <DropdownMenuTrigger /> : undefined}
			onClick={multiple ? undefined : () => onInterrupt(first.id)}
		>
			<Square12 fill="currentColor" />
		</IconButton>
	);
	if (!multiple) return button;
	return (
		<DropdownMenu>
			{button}
			<DropdownMenuContent align="end" side="top" className="w-auto max-w-(--available-width)">
				{replies.map(({ id, label }) => (
					<DropdownMenuItem key={id} onClick={() => onInterrupt(id)}>
						Interrupt {label}
					</DropdownMenuItem>
				))}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

/**
 * Where a message is written: one rounded line, as a messaging app's is, that
 * grows with its text and sends on Enter (Shift+Enter for a new line), with
 * + at its start and Send at its end. The + attaches files, as dropping or
 * pasting them does, or starts a mention; files sit above the text as they
 * upload. Send waits for uploads in progress, and for `sending`, `loading` or
 * `held` to clear. Typing `@`, or choosing a mention
 * from the +, offers everyone in `mentionable` whose name or handle matches
 * what follows it; choosing one writes their handle into the draft, where it
 * shows as a chip of their face and name. Typing `:` and two letters of a
 * shortcode, as in `:th`, offers the emoji it names, and a shortcode closed
 * with its colon, as `:thinking:`, becomes its emoji, which counts as a recent
 * emoji in the picker; the emoji load as the composer appears. With `replyingTo`, a strip
 * over the draft names the message it answers, and with `addressed`, the bots the
 * message goes to. Each is a chip that is taken off by clicking it. Escape stops
 * the reply and takes off the bots inherited from the last message, but not
 * those the draft names, which stay as long as the draft names them.
 */
export function ChatComposer({
	label,
	placeholder,
	model,
	newChat = false,
	value,
	onValueChange,
	onDiscard,
	onSubmit,
	submitLabel,
	maxLength = MESSAGE_MAX_LENGTH,
	sending = false,
	error,
	status,
	mentionable,
	replyingTo,
	addressed,
	attachments,
	notice,
	held,
	loading,
	interrupt,
	queue,
}: {
	/** Names the box for assistive technology, and is its placeholder unless `placeholder` says otherwise. */
	label: string;
	/** What the empty box says, when that is not its name. */
	placeholder?: string;
	/** The model of the bot the message goes to, shown by Send while nothing holds the message back. */
	model?: ReactNode;
	/** The new chat page gives the draft more room and opens the chat as soon as Send succeeds. */
	newChat?: boolean;
	value: string;
	onValueChange: (value: string) => void;
	/** Forgets a previous failed send when the member explicitly clears this draft. */
	onDiscard?: () => void;
	onSubmit: () => void | Promise<void>;
	submitLabel: string;
	maxLength?: number;
	/** A message is on its way, so another cannot be sent yet. */
	sending?: boolean;
	error?: ReactNode;
	/** Said under the draft, level with the model at the other end: who is typing, or who will reply. An error takes its place. */
	status?: ReactNode;
	/** Who the draft can mention, offered in this order. */
	mentionable: readonly MentionTarget[];
	/** The message the draft answers, quoted when it is sent. */
	replyingTo?: { message: MessageReplyTo; onCancel: () => void };
	/** The bots the message goes to, whether the draft names them or the last message did. */
	addressed?: {
		bots: readonly BotParticipant[];
		/** Takes one bot off, however it came to be addressed. */
		onRemove: (bot: BotParticipant) => void;
		/** Takes off the bots inherited from the last message, leaving those the draft names. */
		onClearInherited: () => void;
	};
	/** The draft's files and what attaches, removes and retries them. */
	attachments: Pick<
		ComposerAttachments,
		"items" | "leftOut" | "attach" | "remove" | "retry" | "storageError"
	>;
	/** A strip over everything else in the box, of what the member should know before sending, such as a connector bots can't use. */
	notice?: ReactNode;
	/**
	 * What holds the message back until somebody acts, as a bot it must go to
	 * having no model. It has a row of its own under the draft, which it
	 * describes, and is announced as it changes. Send is off while there is one.
	 */
	held?: ReactNode;
	/** What Send waits for, such as models still loading. Shown in the model's place, on a phone too. */
	loading?: string;
	/**
	 * Stops the replies being written that the member may stop. While there is
	 * nothing to send, its button stands in Send's place.
	 */
	interrupt?: Interrupt;
	/** Enter queues the draft. Only a specific reply may offer Steer, also on Ctrl/Cmd+Enter. */
	queue?: { onSteer?: () => void | Promise<void> };
}) {
	const attachedFiles = attachments.items;
	const sendable = canSend(value, attachedFiles);
	const canSubmit = !held && !loading && !sending && sendable;
	// Taking the reason away announces nothing, so say once that it no longer applies.
	const [wasHeld, setWasHeld] = useState(false);
	if (held && !wasHeld) setWasHeld(true);
	// Without a message to send there is nothing to announce, now or once somebody types one.
	if (wasHeld && !held && !loading && !sendable) setWasHeld(false);
	// Only this page leaves the draft on success. Accepting another file or edit now would lose it.
	const starting = newChat && sending;
	const id = useId();
	const menuId = `${id}-suggestions`;
	const heldId = `${id}-held`;
	const editor = useRef<MentionEditorHandle>(null);
	const strips = useRef<HTMLDivElement>(null);
	const draftBox = useRef<HTMLDivElement>(null);
	// The tall draft starts above its buttons unless only a single row fits.
	const wrapped = useDraftWrapped(draftBox, value) || newChat;
	const composerBox = useRef<HTMLDivElement>(null);
	useAnimatedRelayout(composerBox, draftBox, wrapped);
	const form = useRef<HTMLFormElement>(null);
	const [cursor, setCursor] = useState(value.length);
	const [activeSuggestion, setActiveSuggestion] = useState(0);
	/** Where the `@` or `:` of the menu that was closed is, so only that one stays closed. */
	const [dismissedMenuAt, setDismissedMenuAt] = useState<number>();
	const shortcodeTyped = shortcodeBeingTyped(value, cursor);
	const availableEmoji = useAvailableEmoji()?.emojis;
	const mentionTyped = mentionBeingTyped(value, cursor);
	const menu = starting
		? undefined
		: openMenu(
				shortcodeTyped && availableEmoji
					? {
							kind: "emoji",
							typed: shortcodeTyped,
							matches: findByShortcode(availableEmoji, shortcodeTyped.query),
						}
					: mentionTyped && {
							kind: "mention",
							typed: mentionTyped,
							matches: mentionable.filter((candidate) =>
								matchesQuery(candidate, mentionTyped.query),
							),
						},
				dismissedMenuAt,
			);
	const selectedSuggestion = menu ? Math.min(activeSuggestion, menu.matches.length - 1) : 0;

	// Choosing Reply on a message goes straight on to writing the reply.
	const replyingToId = replyingTo?.message.id;
	useEffect(() => {
		if (replyingToId) editor.current?.focus();
	}, [replyingToId]);

	function handleKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
		if (menu && !event.nativeEvent.isComposing) {
			const count = menu.matches.length;
			if (event.key === "ArrowDown" || event.key === "ArrowUp") {
				event.preventDefault();
				const step = event.key === "ArrowDown" ? 1 : -1;
				setActiveSuggestion((selectedSuggestion + step + count) % count);
				return;
			}
			if (event.key === "Escape") {
				event.preventDefault();
				setDismissedMenuAt(menu.typed.start);
				return;
			}
			// Shift+Enter still breaks the line, and Shift+Tab still moves the focus back.
			const unmodified = !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey;
			if (unmodified && (event.key === "Enter" || event.key === "Tab")) {
				event.preventDefault();
				chooseSuggestion(menu, selectedSuggestion);
				return;
			}
		}
		const addressing = addressed && addressed.bots.length > 0;
		if ((replyingTo || addressing) && event.key === "Escape" && !event.nativeEvent.isComposing) {
			event.preventDefault();
			replyingTo?.onCancel();
			if (addressing) addressed.onClearInherited();
			return;
		}
		if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
		event.preventDefault();
		if (queue?.onSteer && (event.ctrlKey || event.metaKey)) {
			if (canSubmit) void queue.onSteer();
			return;
		}
		form.current?.requestSubmit();
	}

	function chooseSuggestion(open: SuggestionMenu, index: number): void {
		if (open.kind === "mention") {
			const suggestion = open.matches[index];
			if (suggestion) replaceTyped(open.typed, `@${suggestion.handle}`);
			return;
		}
		const emoji = open.matches[index];
		if (!emoji) return;
		replaceTyped(open.typed, emoji.emoji);
		rememberEmoji(emoji.emoji);
	}

	/** Writes `text` over the `@` or `:` and what follows it, then one space: the one already there, or a new one. */
	function replaceTyped(typed: TypedRange, text: string): void {
		const spaceAfter = value[typed.end] === " " ? 1 : 0;
		editor.current?.replace({ start: typed.start, end: typed.end + spaceAfter }, `${text} `);
	}

	/**
	 * Turns a shortcode just closed with its colon, as `:thinking:`, into its
	 * emoji. Says whether it did, as the draft is then reported again with it.
	 */
	function completeShortcode(next: string, caret: number): boolean {
		const closed = shortcodeClosed(next, caret);
		const named = closed && availableEmoji && emojiNamed(availableEmoji, closed.shortcode);
		if (!closed || !named) return false;
		editor.current?.replace(closed, named.emoji);
		rememberEmoji(named.emoji);
		return true;
	}

	/** Starts a mention at the cursor, as typing `@` would, so the same menu opens. */
	function startMention(): void {
		const at = Math.min(cursor, value.length);
		// After a word, a space first: an `@` straight after a letter is an email address.
		const lead = at > 0 && !/\s/.test(value[at - 1] ?? "") ? " @" : "@";
		editor.current?.replace({ start: at, end: at }, lead);
	}

	return (
		<form
			ref={form}
			onMouseDown={(event) => {
				// Blurring the draft brings back the phone tabs and moves the target before the tap lands.
				// Dialogs opened from here render in a portal and manage their own focus.
				if (!draftBox.current?.contains(document.activeElement)) return;
				const action = event.target instanceof Element && event.target.closest("button, a[href]");
				if (action && event.currentTarget.contains(action)) event.preventDefault();
			}}
			onSubmit={(event) => {
				// A dialog opened from a composer notice submits its own form through a portal.
				if (event.target !== event.currentTarget) return;
				event.preventDefault();
				if (!canSubmit) return;
				setWasHeld(false);
				void onSubmit();
			}}
			className="relative flex w-full shrink-0 flex-col"
		>
			{menu?.kind === "mention" && (
				<SuggestionList
					key={menu.typed.query}
					id={menuId}
					strips={strips}
					label="Who to mention"
					items={menu.matches}
					itemKey={mentionTargetKey}
					selected={selectedSuggestion}
					onHighlight={setActiveSuggestion}
					onChoose={(index) => chooseSuggestion(menu, index)}
				>
					{(suggestion) => <MentionOption suggestion={suggestion} />}
				</SuggestionList>
			)}
			{menu?.kind === "emoji" && (
				<SuggestionList
					key={menu.typed.query}
					id={menuId}
					strips={strips}
					label="Emoji matching what was typed"
					items={menu.matches}
					itemKey={(emoji) => emoji.emoji}
					selected={selectedSuggestion}
					onHighlight={setActiveSuggestion}
					onChoose={(index) => chooseSuggestion(menu, index)}
				>
					{(emoji) => <EmojiOption emoji={emoji} />}
				</SuggestionList>
			)}
			{/*
			 * One rounded line as a messaging app's is: +, the draft, and Send, with
			 * what it replies to or carries above them. Mentions and emoji are
			 * typed, and on a phone the model is left to the bot's details. A tap anywhere on it but a control
			 * lands in the draft.
			 */}
			{/* biome-ignore lint/a11y/useKeyWithClickEvents lint/a11y/noStaticElementInteractions: only widens where a pointer reaches the draft, which the keyboard reaches directly. */}
			<div
				ref={composerBox}
				onClick={(event) => {
					if (
						event.currentTarget.contains(event.target as Node) &&
						!(event.target as Element).closest("button, a, input, [contenteditable]")
					) {
						editor.current?.focus();
					}
				}}
				// Its lines sit at its foot (`content-end items-end`), so as it grows up + and Send stay put
				// and the draft is uncovered above them.
				className="focus-ring-within flex cursor-text flex-wrap content-end items-end gap-x-1 overflow-hidden rounded-3xl border border-input bg-card dark:bg-input/30 p-1.5 not-dark:shadow-composer transition-colors max-md:p-1"
			>
				<div
					ref={strips}
					className="-mx-1.5 -mt-1.5 mb-1 flex min-w-0 grow basis-full flex-col empty:hidden max-md:-mx-1 max-md:-mt-1"
				>
					{notice}
					{replyingTo && (
						<ReplyingToStrip message={replyingTo.message} onCancel={replyingTo.onCancel} />
					)}
					{addressed && addressed.bots.length > 0 && (
						<AddressedStrip bots={addressed.bots} onRemove={addressed.onRemove} />
					)}
					<AttachmentTray
						items={attachments.items}
						locked={starting}
						onRemove={attachments.remove}
						onRetry={attachments.retry}
						focusDraft={() => editor.current?.focus()}
					/>
					<LeftOutNote count={attachments.leftOut} />
				</div>
				<div
					ref={draftBox}
					className={cn(
						// On a phone it keeps its narrower padding however it grows.
						"order-2 flex min-w-0 flex-1 items-start px-1 py-0.5 max-md:px-1 max-md:py-1",
						// Once it runs past a line, the draft has the whole width, over + and Send.
						wrapped &&
							"order-0 basis-full px-1.5 pt-1 pb-1.5 compact-chat:order-2 compact-chat:basis-0",
						newChat && "min-h-20 px-2.5 pt-2 compact-chat:min-h-0",
						(held || menu) &&
							"compact-held-chat:order-2 compact-held-chat:-my-1 compact-held-chat:min-h-0 compact-held-chat:basis-0 compact-held-chat:self-center",
					)}
				>
					<MentionEditor
						ref={editor}
						id={id}
						label={label}
						placeholder={placeholder ?? label}
						readOnly={starting}
						value={value}
						mentionable={mentionable}
						maxLength={maxLength}
						onValueChange={(next, caret) => {
							if (completeShortcode(next, caret)) return;
							onValueChange(next);
							setCursor(caret);
							setActiveSuggestion(0);
							setDismissedMenuAt(undefined);
						}}
						onCaretChange={setCursor}
						onFocus={() => setDismissedMenuAt(undefined)}
						onBlur={() => setDismissedMenuAt(menu?.typed.start)}
						onKeyDown={handleKeyDown}
						onPaste={(event) => {
							const { files, types } = event.clipboardData;
							// Office apps put a picture of what was copied beside its text, which is what was meant.
							if (files.length === 0 || types.includes("text/plain")) return;
							event.preventDefault();
							attachments.attach([...files]);
						}}
						aria-controls={menu ? menuId : undefined}
						aria-activedescendant={menu ? `${menuId}-${selectedSuggestion}` : undefined}
						aria-describedby={held ? heldId : undefined}
					/>
				</div>
				<AttachButton
					disabled={starting}
					full={attachedFiles.length >= MAX_ATTACHMENTS_PER_MESSAGE}
					onAttach={attachments.attach}
					mentionable={mentionable}
					onMention={startMention}
					onDiscard={
						value || attachedFiles.length || replyingTo
							? () => {
									onDiscard?.();
									onValueChange("");
									replyingTo?.onCancel();
									for (const item of attachedFiles) attachments.remove(item.key);
								}
							: undefined
					}
				/>
				{value.trim() === "" && attachedFiles.length === 0 && interrupt && (
					<InterruptButton {...interrupt} />
				)}
				{(value.trim() !== "" || attachedFiles.length > 0) && (
					<Row gap={1} className="order-4 ml-auto shrink-0 max-md:order-3">
						{queue?.onSteer && (
							<Tooltip>
								<TooltipTrigger
									render={
										<Button
											type="button"
											variant="ghost"
											disabled={!canSubmit}
											aria-keyshortcuts="Control+Enter Meta+Enter"
											onClick={queue.onSteer}
										>
											Steer
										</Button>
									}
								/>
								<TooltipContent side="top">
									Redirect this reply and withdraw pending approvals (Ctrl or ⌘ + Enter)
								</TooltipContent>
							</Tooltip>
						)}
						<Button
							type="submit"
							aria-label={submitLabel}
							disabled={!canSubmit}
							size={queue ? "default" : "icon"}
						>
							{queue ? "Queue" : <ArrowUp aria-hidden />}
						</Button>
					</Row>
				)}
			</div>
			{/* Always here, as a live region added along with its words may not be read out. */}
			<div id={heldId} aria-live="polite" aria-atomic="true">
				{held ? (
					<HeldNote>{held}</HeldNote>
				) : (
					wasHeld && !loading && <span className="sr-only">You can send your message now.</span>
				)}
			</div>
			<div className="flex items-start gap-3 px-1 pt-1.5 text-muted-foreground text-xs empty:hidden">
				<div aria-live="polite" className="min-w-0 text-destructive empty:hidden">
					{error ?? attachments.storageError}
				</div>
				{!error && status && <div className="min-w-0 wrap-anywhere">{status}</div>}
				{loading ? (
					<Text align="end" className="ml-auto">
						{loading}
					</Text>
				) : (
					!held && (
						<SendNote>
							{filesNote(attachedFiles) ?? (queue ? "Enter to queue" : (model ?? "Enter to send"))}
						</SendNote>
					)
				)}
			</div>
		</form>
	);
}

/**
 * By Send: what is attached, else the model that answers, else how to send
 * it. A phone, with its own Send key, has none.
 */
function SendNote({ children }: { children: ReactNode }) {
	return (
		<span className="min-w-0 flex-1 truncate text-right max-md:hidden [@media(hover:none)]:hidden">
			{children}
		</span>
	);
}

/** Under the draft, the whole width: why Send is off. */
function HeldNote({ children }: { children: ReactNode }) {
	return (
		<div className="flex flex-col items-start px-1 pt-1.5 text-muted-foreground text-xs">
			{children}
		</div>
	);
}

/**
 * A strip over the draft, one line high at least: what it replies to, whom it
 * goes to, or a notice about sending it. `className` adds to or overrides the
 * row's layout.
 */
export function ComposerStrip({
	children,
	className,
}: {
	children: ReactNode;
	className?: string;
}) {
	return (
		<div
			className={cn(
				"flex min-h-9 items-center gap-1.5 border-border border-b px-3 py-1.5 text-muted-foreground text-xs",
				className,
			)}
		>
			{children}
		</div>
	);
}

/** Over the draft, the message it answers: its author, which stops the reply when clicked, and its first line. */
function ReplyingToStrip({ message, onCancel }: { message: MessageReplyTo; onCancel: () => void }) {
	const { author } = message;
	const name = messageAuthorName(author);
	return (
		<ComposerStrip>
			<span className="shrink-0">Replying to</span>
			{author.kind === "automation_trigger" ? (
				<span className="shrink-0 font-semibold text-foreground">{name}</span>
			) : (
				<RemovableChip target={author} label={`Stop replying to ${name}`} onRemove={onCancel} />
			)}
			<span className="min-w-0 flex-1 truncate">{message.preview}</span>
		</ComposerStrip>
	);
}

/** Over the draft, the bots it goes to, each taken off by clicking it. */
function AddressedStrip({
	bots,
	onRemove,
}: {
	bots: readonly BotParticipant[];
	onRemove: (bot: BotParticipant) => void;
}) {
	return (
		<ComposerStrip className="flex-wrap">
			<span className="shrink-0">To</span>
			{bots.map((bot) => (
				<RemovableChip
					key={bot.id}
					target={bot}
					label={`Stop sending to ${bot.name}`}
					onRemove={() => onRemove(bot)}
				/>
			))}
		</ComposerStrip>
	);
}

/** A recipient the member can remove before sending. */
function RemovableChip({
	target,
	label,
	onRemove,
}: {
	target: MentionTarget;
	label: string;
	onRemove: () => void;
}) {
	return (
		<Tooltip>
			<TooltipTrigger
				type="button"
				className="group/chip inline-flex min-h-6 min-w-0 items-center"
				aria-label={label}
				onClick={onRemove}
			>
				<MentionChip target={target} removable />
			</TooltipTrigger>
			<TooltipContent>{label}</TooltipContent>
		</Tooltip>
	);
}

function mentionMenuLabel(targets: readonly MentionTarget[]) {
	if (!targets.length) return;
	if (targets.every(({ kind }) => kind === "bot")) return "Mention a bot";
	if (targets.every(({ kind }) => kind !== "bot")) return "Mention a member";
	return "Mention a bot or member";
}

/**
 * The + at the start, opening a menu of what can be added: files, through the
 * system's file picker, or a mention. At the file limit the menu says so.
 */
export function AttachButton({
	disabled,
	full,
	onAttach,
	mentionable = [],
	onMention,
	onDiscard,
}: {
	disabled: boolean;
	full: boolean;
	onAttach: (files: File[]) => void;
	mentionable?: readonly MentionTarget[];
	/** Starts a mention in the draft, from the + menu. */
	onMention?: () => void;
	onDiscard?: () => void;
}) {
	const picker = useRef<HTMLInputElement>(null);
	const mention = mentionMenuLabel(mentionable);
	// Run once the menu has closed, as closing gives focus back to the + and would take it from the draft.
	const afterClose = useRef<() => void>(undefined);
	const input = (
		<Input
			type="file"
			disabled={disabled}
			ref={picker}
			multiple
			hidden
			onChange={(event) => {
				const files = [...(event.currentTarget.files ?? [])];
				// Cleared, so choosing the same file again still counts as a change.
				event.currentTarget.value = "";
				if (files.length > 0) onAttach(files);
			}}
		/>
	);
	if (!onMention)
		return (
			<>
				{input}
				<Button
					type="button"
					variant="outline"
					className="self-start"
					disabled={disabled || full}
					onClick={() => picker.current?.click()}
				>
					<Paperclip aria-hidden /> Add files
				</Button>
			</>
		);
	return (
		<>
			{input}
			<DropdownMenu
				onOpenChangeComplete={(open) => {
					if (open) return;
					afterClose.current?.();
					afterClose.current = undefined;
				}}
			>
				<IconButton
					label="Add"
					side="top"
					size="icon"
					render={<DropdownMenuTrigger disabled={disabled} />}
					className="order-1 data-popup-open:bg-accent data-popup-open:text-foreground max-md:size-9"
				>
					<Plus className="max-md:hidden" />
					<Plus20 className="size-5 md:hidden" />
				</IconButton>
				<DropdownMenuContent side="top" align="start" className="min-w-56">
					<DropdownMenuItem
						disabled={full}
						// Straight from the click, as a browser opens its file picker only in answer to one.
						onClick={() => picker.current?.click()}
					>
						<Paperclip aria-hidden />
						{full ? `${MAX_ATTACHMENTS_PER_MESSAGE} files is the most` : "Upload files"}
					</DropdownMenuItem>
					{mention && (
						<DropdownMenuItem
							onClick={() => {
								afterClose.current = onMention;
							}}
						>
							<AtSign aria-hidden />
							{mention}
						</DropdownMenuItem>
					)}
					{onDiscard && (
						<DropdownMenuItem variant="destructive" onClick={onDiscard}>
							<Trash aria-hidden />
							Discard draft
						</DropdownMenuItem>
					)}
				</DropdownMenuContent>
			</DropdownMenu>
		</>
	);
}

/** What holds the message back, or how full it is of files, for beside Send; nothing when neither. */
function filesNote(items: readonly ComposerAttachment[]): string | undefined {
	const readiness = sendReadiness(items);
	if (!readiness.ready && readiness.failed > 0) {
		const action = items.some(({ upload }) => upload.state === "failed" && upload.retryable)
			? "Remove or retry"
			: "Remove";
		return readiness.failed === 1
			? `${action} the file that failed`
			: `${action} the ${readiness.failed} files that failed`;
	}
	if (!readiness.ready) return `${formatCount(readiness.uploading, "file", "files")} uploading`;
	if (items.length >= MAX_ATTACHMENTS_PER_MESSAGE) {
		return `${MAX_ATTACHMENTS_PER_MESSAGE} of ${MAX_ATTACHMENTS_PER_MESSAGE} files`;
	}
	return undefined;
}

/** Where an `@` or `:` was typed in the draft, and what follows it. */
interface TypedRange {
	start: number;
	end: number;
	query: string;
}

/** What the menu over the draft offers for what is being typed. */
type SuggestionMenu =
	| { kind: "mention"; typed: TypedRange; matches: readonly MentionTarget[] }
	| { kind: "emoji"; typed: TypedRange; matches: readonly Emoji[] };

/** The menu, unless it has nothing to offer or was closed where it was typed. */
function openMenu(
	menu: SuggestionMenu | undefined,
	dismissedAt: number | undefined,
): SuggestionMenu | undefined {
	if (!menu || menu.matches.length === 0 || menu.typed.start === dismissedAt) return undefined;
	return menu;
}

/**
 * What matches what is being typed, floating over the messages above the
 * composer. The focus stays in the draft: arrow keys move the highlight,
 * which the draft points to as its active descendant.
 */
function SuggestionList<Item>({
	id,
	strips,
	label,
	items,
	itemKey,
	selected,
	onHighlight,
	onChoose,
	children: renderItem,
}: {
	id: string;
	strips: RefObject<HTMLDivElement | null>;
	label: string;
	items: readonly Item[];
	itemKey: (item: Item) => string;
	selected: number;
	onHighlight: (index: number) => void;
	onChoose: (index: number) => void;
	children: (item: Item) => ReactNode;
}) {
	const list = useRef<HTMLDivElement>(null);
	useLayoutEffect(() => {
		const menu = list.current;
		const form = menu?.closest("form");
		const aboveDraft = strips.current;
		if (!menu || !form || !aboveDraft) return;
		// The space above the draft changes as it wraps, the keyboard opens or the header moves.
		const viewport = form.closest(".flex-chat-viewport") ?? document.documentElement;
		const fit = () => {
			const top =
				viewport.getBoundingClientRect().top +
				Number.parseFloat(getComputedStyle(viewport).paddingTop);
			menu.style.setProperty("--space-above-draft", `${form.getBoundingClientRect().top - top}px`);
			menu.style.setProperty("--strip-height", `${aboveDraft.offsetHeight}px`);

			// Scroll only the choices. Scrolling the chat would lose the reader's place.
			const option = menu.children[selected]?.getBoundingClientRect();
			if (!option) return;
			const firstVisible = menu.getBoundingClientRect().top + menu.clientTop;
			const lastVisible = firstVisible + menu.clientHeight;
			if (option.top < firstVisible) menu.scrollTop += option.top - firstVisible;
			else if (option.bottom > lastVisible) menu.scrollTop += option.bottom - lastVisible;
		};
		const observer = new ResizeObserver(fit);
		observer.observe(form);
		observer.observe(aboveDraft);
		observer.observe(viewport);
		viewport.addEventListener("scroll", fit);
		fit();
		return () => {
			observer.disconnect();
			viewport.removeEventListener("scroll", fit);
		};
	}, [selected, strips]);
	return (
		<div
			ref={list}
			id={id}
			role="listbox"
			aria-label={label}
			className="absolute fit-chat-suggestions left-1.5 z-20 w-72 max-w-composer-menu overflow-y-auto overscroll-contain rounded-lg border border-input bg-popover p-1 text-foreground shadow-md max-sm:w-full"
		>
			{items.map((item, index) => (
				<button
					key={itemKey(item)}
					id={`${id}-${index}`}
					type="button"
					role="option"
					tabIndex={-1}
					aria-selected={index === selected}
					// Moving a list under a stationary pointer must preserve the keyboard selection.
					onPointerMove={(event) => {
						if (event.pointerType !== "touch") onHighlight(index);
					}}
					onClick={() => onChoose(index)}
					className="flex w-full items-center gap-2.5 rounded-sm px-2 py-1.5 text-left aria-selected:bg-secondary"
				>
					{renderItem(item)}
				</button>
			))}
		</div>
	);
}

function MentionOption({ suggestion }: { suggestion: MentionTarget }) {
	if (suggestion.kind === "group") {
		return (
			<>
				<span
					aria-hidden
					className="grid size-7 shrink-0 place-items-center rounded-full bg-secondary text-muted-foreground"
				>
					<AtSign />
				</span>
				<span className="flex min-w-0 flex-1 flex-col gap-px">
					<span className="truncate font-medium text-sm">@{suggestion.handle}</span>
					<span className="truncate text-muted-foreground text-xs">
						Notifies {formatCount(suggestion.notifies.length, "member", "members")}
					</span>
				</span>
			</>
		);
	}
	const participant = suggestion;
	return (
		<>
			<ParticipantAvatar participant={participant} size={26} />
			<span className="flex min-w-0 flex-1 flex-col gap-px">
				<span className="truncate font-medium text-sm">{participant.name}</span>
				<span className="truncate text-muted-foreground text-xs">
					{participant.kind === "bot" ? "Bot" : `@${participant.handle}`}
				</span>
			</span>
		</>
	);
}

function EmojiOption({ emoji }: { emoji: Emoji }) {
	return (
		<>
			<span aria-hidden className="grid size-7 place-items-center text-xl leading-none">
				{emoji.emoji}
			</span>
			<span className="min-w-0 flex-1 truncate text-sm">
				<span className="sr-only">{emoji.emoji} </span>:{emoji.shortcodes[0]}:
			</span>
		</>
	);
}

/** The characters of a shortcode, as `thinking`, `+1` or `flag-gb`. */
const SHORTCODE = "[a-z0-9_+-]";
/** How much of a shortcode is typed before emoji are offered, so `:)` and `:D` stay as they are. */
const MIN_SHORTCODE_TYPED = 2;

/**
 * The shortcode the cursor is in: a `:` at the start of a word, as a time
 * like 10:30 or a link's `://` is not, and at least two of a shortcode's
 * characters after it. It ends past any shortcode characters after the cursor.
 */
function shortcodeBeingTyped(value: string, cursor: number): TypedRange | undefined {
	const typed = new RegExp(`(?:^|[\\s(]):(${SHORTCODE}{${MIN_SHORTCODE_TYPED},})$`, "i").exec(
		value.slice(0, cursor),
	);
	const query = typed?.[1];
	if (!query) return undefined;
	const rest = new RegExp(`^${SHORTCODE}*`, "i").exec(value.slice(cursor))?.[0] ?? "";
	return { start: cursor - query.length - 1, end: cursor + rest.length, query };
}

/** A shortcode closed with its colon just before the cursor, as `:thinking:`. */
function shortcodeClosed(value: string, cursor: number) {
	const closed = new RegExp(`(?:^|[\\s(]):(${SHORTCODE}+):$`, "i").exec(value.slice(0, cursor));
	const shortcode = closed?.[1];
	if (!shortcode) return undefined;
	return { start: cursor - shortcode.length - 2, end: cursor, shortcode };
}

/**
 * The mention the cursor is in: an `@` where the API would read one, and what
 * has been typed after it on the same line. Spaces are allowed, so a member can
 * type a name as it is written, but not straight after the `@`: in "meet @ noon"
 * the `@` means "at". It ends past any handle characters after the cursor, so
 * choosing someone with the cursor inside a handle replaces all of it.
 */
function mentionBeingTyped(value: string, cursor: number): TypedRange | undefined {
	const typed = /@(?!\s)([^@\n]*)$/.exec(value.slice(0, cursor));
	if (!typed || !canStartMention(value, typed.index)) return undefined;
	const restOfHandle = /^[a-z0-9-]*/i.exec(value.slice(cursor))?.[0] ?? "";
	return { start: typed.index, end: cursor + restOfHandle.length, query: typed[1] ?? "" };
}

function matchesQuery(suggestion: MentionTarget, query: string): boolean {
	const lowered = query.toLocaleLowerCase();
	return (
		suggestion.handle.includes(lowered) ||
		(suggestion.kind !== "group" && suggestion.name.toLocaleLowerCase().includes(lowered))
	);
}
