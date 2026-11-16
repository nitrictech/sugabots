import { ChevronDown, ChevronUp } from "@nitric/suga-icons";
import {
	isAttached,
	MESSAGE_PREVIEW_CHARACTERS,
	type Message,
	messageAuthorName,
	quotedProse,
} from "@sugabots/contracts";
import { cn } from "cn";
import {
	type CSSProperties,
	type MouseEvent,
	type RefObject,
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { matchesMedia, REDUCED_MOTION } from "@/lib/media.ts";
import { listNames } from "@/lib/name-list.ts";
import { IconButton } from "@/ui/primitives/icon-button.tsx";
import { chooseQuoteTone } from "./ChatMessages.tsx";
import { type ChatLogPosition, type MessagePlace, useMessagePlaces } from "./chat-log-position.ts";

/** The fewest marks worth a minimap: with one, there is nowhere else to go. */
const MIN_MARKS = 2;
/** How far the strip sits in from the log's edge. */
const STRIP_INSET_PX = 12;
const STRIP_MAX_WIDTH_PX = 40;
/** The room left of the column from which the minimap stays shown; with less, it shows while hovered or focused. */
const SHOWN_ROOM_PX = 48;
/** The narrowest strip whose arrows take the pointer; beside a narrower one they would reach over the column. */
const ARROWS_MIN_STRIP_WIDTH_PX = 14;
/** How wide a mark is drawn by how many marks it is from the one pointed at: itself, its neighbours, theirs. */
const POINTED_MARK_WIDTHS = ["scale-x-100", "scale-x-67", "scale-x-42"];
/** How wide every other mark is drawn, and every mark while none is pointed at. */
const RESTING_MARK_WIDTH = "scale-x-33";
/** How far below the top of the log, or the header over it, a message jumped to sits. */
const JUMPED_TO_GAP_PX = 24;
/**
 * How far below the top of the log, or the header over it, a message must
 * reach to be the current one: just past where a jump leaves a message, so the
 * end of the message before it, left in view above, doesn't count.
 */
const CURRENT_GAP_PX = JUMPED_TO_GAP_PX + 1;
/** How far one line of a wheel that turns by lines scrolls. */
const WHEEL_LINE_PX = 16;
/** How long a mouse wheel's notch takes to scroll the log. */
const WHEEL_GLIDE_MS = 150;
/** The ratios of `wheelDeltaY` to `-deltaY` that mark a touchpad; a mouse wheel's notches give others. */
const TOUCHPAD_WHEEL_RATIOS = [1, 3];
/** How much of a message the card reads: more than its three lines can show. */
const CARD_TEXT_CHARACTERS = 300;

/** A member's message, with the first bot message after it, even past other members' messages. */
interface Mark {
	message: Message;
	reply: Message | undefined;
}

/** Where the press the mouse is holding began: on the strip, or elsewhere and dragged across it. */
type PressStart = "strip" | "elsewhere";

/** A mouse wheel's scroll of the log under way, eased out over `WHEEL_GLIDE_MS`. */
interface Glide {
	from: number;
	to: number;
	startedAt: number;
	/** Where the glide last put the log, to tell how far anything else has scrolled it since. */
	written: number;
	frame: number;
	/** Ends the glide at the viewer's next key or press. */
	interruptions: AbortController;
}

/** The glide each log is in the middle of. */
const glides = new WeakMap<HTMLElement, Glide>();

/**
 * Beside a chat's log, a mark for each member's message loaded, oldest at
 * the top. Pointing at a mark, or focusing the strip and moving with
 * the arrow keys, shows what was said and the reply; a click or Enter jumps
 * there. The arrows above and below step on from the message in view.
 */
export function ChatMinimap({
	messages,
	position,
	column,
	header,
}: {
	/** The chat's messages loaded, oldest first. */
	messages: readonly Message[];
	position: Pick<ChatLogPosition, "viewport" | "scrollToMessage">;
	/** The column the messages are in; the minimap keeps to the room left of it. */
	column: RefObject<HTMLDivElement | null>;
	/** The chat's header: while it is over the log, what it covers is out of view, and a message jumped to is kept clear of it. */
	header: RefObject<HTMLElement | null>;
}) {
	const marks = marksOf(messages);
	if (marks.length < MIN_MARKS) return null;
	return (
		<Minimap
			marks={marks}
			loadedIds={messages.map((message) => message.id).join(" ")}
			position={position}
			column={column}
			header={header}
		/>
	);
}

/** The strip, while the log leaves room for it left of the column. */
function Minimap({
	marks,
	loadedIds,
	position,
	column,
	header,
}: {
	marks: readonly Mark[];
	/** The ids of the messages loaded, space-separated. */
	loadedIds: string;
	position: Pick<ChatLogPosition, "viewport" | "scrollToMessage">;
	column: RefObject<HTMLDivElement | null>;
	header: RefObject<HTMLElement | null>;
}) {
	const { roomPx, headerOverlapPx } = useLogLayout(position.viewport, column, header);
	const stripWidthPx = Math.max(
		0,
		Math.min(STRIP_MAX_WIDTH_PX, Math.floor(roomPx) - STRIP_INSET_PX),
	);
	// With no room, there's no strip to point at, nor to reach from the keyboard.
	if (stripWidthPx === 0) return null;
	return (
		<MinimapStrip
			marks={marks}
			loadedIds={loadedIds}
			position={position}
			widthPx={stripWidthPx}
			staysShown={roomPx >= SHOWN_ROOM_PX}
			headerOverlapPx={headerOverlapPx}
		/>
	);
}

function MinimapStrip({
	marks,
	loadedIds,
	position,
	widthPx,
	staysShown,
	headerOverlapPx,
}: {
	marks: readonly Mark[];
	/** The ids of the messages loaded, space-separated. */
	loadedIds: string;
	position: Pick<ChatLogPosition, "viewport" | "scrollToMessage">;
	widthPx: number;
	/** Whether it stays shown, rather than showing only while hovered or focused. */
	staysShown: boolean;
	/** How far the header reaches down over the log. */
	headerOverlapPx: number;
}) {
	const markIds = marks.map((mark) => mark.message.id).join(" ");
	// Next stops once the last message loaded is in view, whoever wrote it.
	const lastId = loadedIds.split(" ").at(-1) ?? "";
	const places = useMessagePlaces(
		position.viewport,
		`${markIds} ${lastId}`,
		loadedIds,
		headerOverlapPx,
	);
	const placesForCurrent = useMessagePlaces(
		position.viewport,
		markIds,
		loadedIds,
		headerOverlapPx + CURRENT_GAP_PX,
	);
	const wheelTarget = useWheelScrollsLog(position.viewport);
	const [pointedAt, setPointedAt] = useState<number>();
	const [pressStart, setPressStart] = useState<PressStart>();
	const stopWaitingForRelease = useRef<() => void>(undefined);
	// Gone mid-press, as when the window narrows, it stops listening for the release.
	useEffect(() => () => stopWaitingForRelease.current?.(), []);

	const lastIndex = marks.length - 1;
	const topOf = (index: number) => `${(index / lastIndex) * 100}%`;
	const markIndexAt = (event: MouseEvent<HTMLElement>) => {
		const strip = event.currentTarget.getBoundingClientRect();
		const along = Math.min(1, Math.max(0, (event.clientY - strip.top) / strip.height));
		return Math.round(along * lastIndex);
	};
	const jumpTo = (mark: Mark | undefined) => {
		if (mark) position.scrollToMessage(mark.message.id, headerOverlapPx + JUMPED_TO_GAP_PX);
	};
	const notePress = (start: PressStart) => {
		if (pressStart) return;
		setPressStart(start);
		stopWaitingForRelease.current = whenMouseReleased(() => setPressStart(undefined));
	};
	const current = currentMarkIndex(marks, placesForCurrent);
	const lastInView = places.get(lastId) === "visible";
	const pointed = pointedAt === undefined ? undefined : marks[pointedAt];
	const pointedMessage = pointed?.message;
	const label = useMemo(
		() =>
			pointedMessage && `Jump to message: ${textOf(pointedMessage, MESSAGE_PREVIEW_CHARACTERS)}`,
		[pointedMessage],
	);
	const arrowsTakePointer = widthPx >= ARROWS_MIN_STRIP_WIDTH_PX;

	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: only notes where a press began, to tell scrubbing the strip from a drag that crosses it; the strip's button takes the keyboard.
		<div
			ref={wheelTarget}
			className={cn(
				"group/minimap absolute top-1/2 z-20 h-minimap-strip -translate-y-1/2",
				pressStart === "elsewhere" && "pointer-events-none",
				!staysShown &&
					"hidden opacity-0 transition-opacity duration-150 hover:opacity-100 focus-within:opacity-100 pointer-fine:block motion-reduce:transition-none",
			)}
			style={{ left: STRIP_INSET_PX, width: widthPx, "--marks": marks.length } as CSSProperties}
			onMouseDown={() => notePress("strip")}
			// A drag that began elsewhere, such as selecting text, crosses the strip without moving through it.
			onMouseMove={(event) => {
				if (event.buttons !== 0) notePress("elsewhere");
			}}
		>
			<MinimapArrow
				direction="previous"
				to={current === undefined ? undefined : marks[current - 1]}
				takesPointer={arrowsTakePointer}
				onStep={jumpTo}
			/>
			<button
				type="button"
				aria-label={label ?? "Jump to a message"}
				className="focus-ring absolute inset-y-0 left-0 w-full cursor-pointer before:absolute before:inset-x-0 before:-inset-y-1"
				onMouseDown={(event) => event.preventDefault()}
				onMouseMove={(event) => {
					if (event.buttons === 0 || pressStart === "strip") setPointedAt(markIndexAt(event));
				}}
				onMouseLeave={(event) => {
					// Focused, it keeps the mark picked for Enter, as its label says.
					if (event.currentTarget !== document.activeElement) setPointedAt(undefined);
				}}
				onClick={(event) => {
					// Enter, Space or a screen reader click with no pointer: to the mark the label names.
					if (event.detail === 0) {
						jumpTo(pointed);
						return;
					}
					jumpTo(marks[markIndexAt(event)]);
					event.currentTarget.blur();
				}}
				onFocus={() => setPointedAt((index) => index ?? current ?? 0)}
				onBlur={() => setPointedAt(undefined)}
				onKeyDown={(event) => {
					const to = markAfterKey(event.key, pointedAt, lastIndex);
					if (to === undefined) return;
					event.preventDefault();
					setPointedAt(to);
				}}
			>
				<span
					aria-hidden
					className="pointer-events-none absolute inset-y-0 left-3 w-px bg-border/15"
				/>
				{marks.map((mark, index) => {
					const fromPointed = pointedAt === undefined ? undefined : Math.abs(index - pointedAt);
					return (
						<span
							key={mark.message.id}
							aria-hidden
							className={cn(
								"pointer-events-none absolute left-0 h-0.5 w-6 origin-left -translate-y-1/2 rounded-full transition-transform duration-150 after:absolute after:inset-0 after:rounded-full after:bg-foreground/55 after:transition-opacity after:duration-150 motion-reduce:transition-none motion-reduce:after:transition-none",
								fromPointed === 0 ? "bg-muted-foreground/60" : "bg-muted-foreground/25",
								places.get(mark.message.id) === "visible" ? "after:opacity-100" : "after:opacity-0",
								(fromPointed !== undefined && POINTED_MARK_WIDTHS[fromPointed]) ||
									RESTING_MARK_WIDTH,
							)}
							style={{ top: topOf(index) }}
						/>
					);
				})}
			</button>
			<MinimapArrow
				direction="next"
				to={lastInView ? undefined : marks[current === undefined ? 0 : current + 1]}
				takesPointer={arrowsTakePointer}
				onStep={jumpTo}
			/>
			{pointed && pointedAt !== undefined && <MarkPreview mark={pointed} top={topOf(pointedAt)} />}
		</div>
	);
}

/** Above or below the strip, a step to the message before or after the one in view, shown while the minimap is pointed at or focused. */
function MinimapArrow({
	direction,
	to,
	takesPointer,
	onStep,
}: {
	direction: "previous" | "next";
	/** The mark it steps to, if there is one. */
	to: Mark | undefined;
	takesPointer: boolean;
	onStep: (mark: Mark) => void;
}) {
	const previous = direction === "previous";
	return (
		<span
			className={cn(
				"absolute left-1 z-10 inline-flex -translate-x-1/2 opacity-0 transition-opacity duration-150 group-focus-within/minimap:opacity-100 motion-reduce:transition-none",
				takesPointer ? "group-hover/minimap:opacity-100" : "pointer-events-none",
				previous ? "bottom-full mb-1.5" : "top-full mt-1.5",
			)}
		>
			<IconButton
				label={previous ? "Previous message" : "Next message"}
				side={previous ? "top" : "bottom"}
				size="icon-xs"
				disabled={!to}
				onClick={() => to && onStep(to)}
			>
				{previous ? <ChevronUp aria-hidden /> : <ChevronDown aria-hidden />}
			</IconButton>
		</span>
	);
}

/** Beside the mark pointed at: who wrote its message, what they said, and the start of the reply. */
function MarkPreview({ mark, top }: { mark: Mark; top: string }) {
	const { message, reply } = mark;
	const messageText = useMemo(() => textOf(message, CARD_TEXT_CHARACTERS), [message]);
	const replyText = useMemo(() => (reply ? textOf(reply, CARD_TEXT_CHARACTERS) : ""), [reply]);
	return (
		<div
			aria-hidden
			className={cn(
				"pointer-events-none absolute left-8 flex w-80 -translate-y-1/2 flex-col gap-1 rounded-lg bg-popover p-3 text-popover-foreground text-sm shadow-md ring-1 ring-foreground/10",
			)}
			style={{ top }}
		>
			<AuthorName message={message} className="text-xs" />
			<span className="truncate font-medium text-foreground">{messageText}</span>
			{reply && replyText && (
				<span className="line-clamp-3 text-muted-foreground">
					<AuthorName message={reply} /> {replyText}
				</span>
			)}
		</div>
	);
}

/** Who wrote `message`, in the colour their name has in its chat. */
function AuthorName({ message, className }: { message: Message; className?: string }) {
	const tone = chooseQuoteTone(message.author, message.chatId);
	return (
		<span className={cn("font-medium", tone.text, className)} style={tone.style}>
			{messageAuthorName(message.author)}
		</span>
	);
}

function marksOf(messages: readonly Message[]): Mark[] {
	const marks: Mark[] = [];
	let nextBotMessage: Message | undefined;
	for (const message of [...messages].reverse()) {
		if (message.author.kind === "bot") nextBotMessage = message;
		else if (message.author.kind === "member") marks.push({ message, reply: nextBotMessage });
	}
	return marks.reverse();
}

/** The mark of the first message in view, else of the last one above the view. */
function currentMarkIndex(
	marks: readonly Mark[],
	places: ReadonlyMap<string, MessagePlace>,
): number | undefined {
	let current: number | undefined;
	for (const [index, mark] of marks.entries()) {
		const place = places.get(mark.message.id);
		if (place === "visible") return index;
		if (place !== "above") return current;
		current = index;
	}
	return current;
}

/** The mark a key moves the pointed-at one to: a mark up or down, or the oldest or latest. */
function markAfterKey(
	key: string,
	pointedAt: number | undefined,
	lastIndex: number,
): number | undefined {
	const from = pointedAt ?? 0;
	if (key === "ArrowUp") return Math.max(0, from - 1);
	if (key === "ArrowDown") return Math.min(lastIndex, from + 1);
	if (key === "Home") return 0;
	if (key === "End") return lastIndex;
	return undefined;
}

/** What a message says, cut at a word to fit `characters`, or the names of all its files when it says nothing. */
function textOf(message: Message, characters: number): string {
	const prose = quotedProse(message, characters);
	if (prose) return prose;
	const names = message.parts
		.filter(isAttached)
		.map((part) => (part.type === "file" ? part.name : part.title));
	// Every name rather than a count of the rest: the card's lines cut what doesn't fit.
	return listNames(names, { maxNamed: names.length });
}

/** Calls `released` once no mouse button is held, wherever the pointer has gone, unless the function it returns stops it first. */
function whenMouseReleased(released: () => void): () => void {
	const waiting = new AbortController();
	const check = (event: globalThis.MouseEvent) => {
		if (event.buttons !== 0) return;
		waiting.abort();
		released();
	};
	window.addEventListener("mouseup", check, { signal: waiting.signal });
	window.addEventListener("mousemove", check, { signal: waiting.signal });
	return () => waiting.abort();
}

/**
 * How much room the log leaves left of the column, and how far the header
 * reaches down over the log, followed as any of them changes size or the
 * header moves over or off the log.
 */
function useLogLayout(
	viewport: RefObject<HTMLDivElement | null>,
	column: RefObject<HTMLDivElement | null>,
	header: RefObject<HTMLElement | null>,
): { roomPx: number; headerOverlapPx: number } {
	const [layout, setLayout] = useState({ roomPx: 0, headerOverlapPx: 0 });
	useLayoutEffect(() => {
		const viewportElement = viewport.current;
		const columnElement = column.current;
		const headerElement = header.current;
		if (!viewportElement || !columnElement) return;
		const measure = () => {
			const log = viewportElement.getBoundingClientRect();
			const roomPx = columnElement.getBoundingClientRect().left - log.left;
			const headerBottomPx = headerElement
				? headerElement.getBoundingClientRect().bottom - log.top
				: 0;
			const headerOverlapPx = Math.max(0, Math.round(headerBottomPx));
			setLayout((previous) =>
				previous.roomPx === roomPx && previous.headerOverlapPx === headerOverlapPx
					? previous
					: { roomPx, headerOverlapPx },
			);
		};
		const observer = new ResizeObserver(measure);
		observer.observe(viewportElement);
		observer.observe(columnElement);
		if (headerElement) observer.observe(headerElement);
		measure();
		return () => observer.disconnect();
	}, [viewport, column, header]);
	return layout;
}

/** A ref for the element a wheel turned over scrolls the log from: the minimap is beside the log rather than in it. */
function useWheelScrollsLog(viewport: RefObject<HTMLDivElement | null>) {
	return useCallback(
		(element: HTMLDivElement | null) => {
			if (!element) return;
			const onWheel = (wheel: WheelEvent) => {
				if (viewport.current) scrollByWheel(viewport.current, wheel);
			};
			// Not passive, so the wheel scrolls the log alone.
			element.addEventListener("wheel", onWheel, { passive: false });
			return () => element.removeEventListener("wheel", onWheel);
		},
		[viewport],
	);
}

/** Scrolls `scroller` as far as `wheel` would have over it: a touchpad's at once, a mouse's notch in a glide. */
function scrollByWheel(scroller: HTMLElement, wheel: WheelEvent): void {
	// A pinch or a turn with Ctrl held zooms the page instead.
	if (wheel.defaultPrevented || wheel.ctrlKey || wheel.deltaY === 0) return;
	wheel.preventDefault();
	const unitPx =
		wheel.deltaMode === WheelEvent.DOM_DELTA_LINE
			? WHEEL_LINE_PX
			: wheel.deltaMode === WheelEvent.DOM_DELTA_PAGE
				? scroller.clientHeight
				: 1;
	const distancePx = wheel.deltaY * unitPx;
	if (isTouchpad(wheel) || matchesMedia(REDUCED_MOTION)) {
		stopGlide(scroller);
		scroller.scrollBy({ top: distancePx });
	} else {
		glideBy(scroller, distancePx);
	}
}

/** Whether `wheel` came from a touchpad, which scrolls smoothly by itself, rather than a mouse wheel's notch. */
function isTouchpad(wheel: WheelEvent): boolean {
	if (wheel.deltaMode !== WheelEvent.DOM_DELTA_PIXEL) return false;
	const { wheelDeltaY } = wheel as WheelEvent & { wheelDeltaY?: number };
	return (
		wheelDeltaY === undefined ||
		TOUCHPAD_WHEEL_RATIOS.some((ratio) => Math.abs(wheelDeltaY + ratio * wheel.deltaY) < 1)
	);
}

/** Scrolls `scroller` by `distancePx` in a short glide, on from wherever a glide under way was going. */
function glideBy(scroller: HTMLElement, distancePx: number): void {
	const previous = stopGlide(scroller);
	const now = scroller.scrollTop;
	const heading = previous ? previous.to + now - previous.written : now;
	const glide: Glide = {
		from: now,
		to: Math.max(0, Math.min(scroller.scrollHeight - scroller.clientHeight, heading + distancePx)),
		startedAt: performance.now(),
		written: now,
		frame: 0,
		interruptions: new AbortController(),
	};
	for (const type of ["pointerdown", "keydown"]) {
		window.addEventListener(type, () => stopGlide(scroller), {
			capture: true,
			signal: glide.interruptions.signal,
		});
	}
	const step = (time: number) => {
		if (!scroller.isConnected) {
			stopGlide(scroller);
			return;
		}
		// Anything else scrolling the log meanwhile carries the glide along with it.
		const scrolledBy = scroller.scrollTop - glide.written;
		glide.from += scrolledBy;
		glide.to += scrolledBy;
		const progress = Math.min(1, Math.max(0, (time - glide.startedAt) / WHEEL_GLIDE_MS));
		scroller.scrollTop = glide.from + (glide.to - glide.from) * (1 - (1 - progress) ** 3);
		glide.written = scroller.scrollTop;
		if (progress < 1) glide.frame = requestAnimationFrame(step);
		else stopGlide(scroller);
	};
	glide.frame = requestAnimationFrame(step);
	glides.set(scroller, glide);
}

/** Ends the glide `scroller` is in, if any, and returns it. */
function stopGlide(scroller: HTMLElement): Glide | undefined {
	const glide = glides.get(scroller);
	if (!glide) return undefined;
	cancelAnimationFrame(glide.frame);
	glide.interruptions.abort();
	glides.delete(scroller);
	return glide;
}
