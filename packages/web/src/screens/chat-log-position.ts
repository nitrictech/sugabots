import type { ChatMessageItem } from "@sugabots/contracts";
import {
	type RefObject,
	type UIEvent,
	useCallback,
	useEffect,
	useEffectEvent,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import {
	keepFootInView,
	loadOlderKeepingPlace,
	useFollowContentGrowth,
	useSettledAtLatest,
} from "@/lib/follow-latest.ts";
import { matchesMedia, REDUCED_MOTION } from "@/lib/media.ts";
import { messagesIn } from "./chat-items.ts";

/**
 * How close to the foot of the log still counts as at the latest message, both
 * for following new messages and for marking the chat read: about two lines, so
 * a small nudge up is not taken as scrolling away.
 */
const LATEST_IN_VIEW_TOLERANCE_PX = 48;
/** How long what was jumped to stays pointed out. */
const POINTED_OUT_MS = 2000;

/** A message in a chat's log to go to. */
export type ChatLogPoint = { kind: "message"; messageId: string };

/** The pages of a chat's messages, as far as positioning its log needs them. */
interface MessagePages {
	isSuccess: boolean;
	isPending: boolean;
	hasPreviousPage: boolean;
	fetchNextPage: () => Promise<unknown>;
}

/** Where a chat's log is scrolled to, and the ways to move it; see `useChatLogPosition`. */
export interface ChatLogPosition {
	/** For the log's `ref`: the element that scrolls. */
	attachViewport: (element: HTMLDivElement | null) => (() => void) | undefined;
	/** The element that scrolls, once the log has attached it. */
	viewport: RefObject<HTMLDivElement | null>;
	/** For the log's `onScroll`. */
	onScroll: (event: UIEvent<HTMLDivElement>) => void;
	/** Whether the log was last scrolled to its latest message. */
	latestInView: boolean;
	/** Whether the log was last scrolled to its foot, the end of the messages loaded. */
	footInView: boolean;
	/** Whether the log has reached its latest since it opened; on a phone it is hidden until then. */
	settledAtLatest: boolean;
	/** Goes to the latest message, gliding unless the viewer asks for less motion, and follows new ones from there. */
	scrollToLatest: () => void;
	/**
	 * Goes to the latest message as `scrollToLatest` does, from `control`, which is
	 * gone once the log is there: if it has the focus, the focus moves on to the
	 * latest message once that's drawn, as it does to a message jumped to.
	 */
	scrollToLatestFrom: (control: HTMLElement) => void;
	/** Keeps a focused action between the header and the controls above the draft. */
	revealAction: (action: HTMLElement, footerTop: number | undefined) => void;
	/**
	 * Glides, or moves at once for a viewer who asks for less motion, until the
	 * message `messageId` sits `offsetPx` below the log's top. Moving up this
	 * way stops new messages pulling the chat to its foot.
	 */
	scrollToMessage: (messageId: string, offsetPx: number) => void;
	/** Loads the next older page, keeping the messages in view where they are. */
	loadOlder: () => Promise<void>;
	/** What was just jumped to, pointed out for a moment. */
	pointedOut: ChatLogPoint | undefined;
	/** A linked message absent from its chat. */
	missingPoint: ChatLogPoint | undefined;
}

/**
 * Keeps a chat's log at its latest message: opened there, and following each
 * new one while the viewer stays at the foot, until they scroll up or jump
 * away to a linked message or a quoted one.
 */
export function useChatLogPosition({
	messages,
	latestItemRevision,
	items,
	target,
	openLatest,
	logReady,
}: {
	messages: MessagePages;
	/** Changes whenever the newest item does; see `chatItemRevision`. */
	latestItemRevision: string;
	/** The items loaded, to tell whether what is jumped to is among them. */
	items: readonly ChatMessageItem[];
	target: JumpTarget | undefined;
	openLatest: () => void;
	logReady: boolean;
}): ChatLogPosition {
	const viewport = useRef<HTMLDivElement>(null);
	const positionedAtLatest = useRef(false);
	const followingLatest = useRef(true);
	const lastScrollTop = useRef<number>(undefined);
	// Where the log was last scrolled to. `followingLatest` is the intent to stay
	// at the latest message, which can be set before the scroll that gets there.
	const [footInView, setFootInView] = useState(true);
	// Whether the focus moves on to the latest message once that's drawn; see `scrollToLatestFrom`.
	const [handingFocusToLatest, setHandingFocusToLatest] = useState(false);

	useLayoutEffect(() => {
		const element = viewport.current;
		if (!latestItemRevision || !element) return;
		if (!positionedAtLatest.current || followingLatest.current) {
			element.scrollTop = element.scrollHeight;
			positionedAtLatest.current = true;
		}
		setFootInView(atLatest(element));
	}, [latestItemRevision]);

	const loadOlder = () => loadOlderKeepingPlace(viewport.current, messages.fetchNextPage);

	const settledAtLatest = useSettledAtLatest(viewport, followingLatest, !messages.isPending);
	const shown = target !== undefined && isLoaded(items, target.point);
	const jump = useJumpToPoint({
		target,
		shown,
		ready: logReady && messages.isSuccess && settledAtLatest,
		viewport,
		onJumped: holdPosition,
	});

	useEffect(() => {
		const element = viewport.current;
		const atLatestPage = messages.isSuccess && !messages.hasPreviousPage && !target;
		if (!handingFocusToLatest || !element || !atLatestPage) return;
		const latest = messagesIn(items).at(-1);
		const row = latest && elementOf(element, { kind: "message", messageId: latest.id });
		if (row) focusRow(row);
		setHandingFocusToLatest(false);
	}, [handingFocusToLatest, messages.isSuccess, messages.hasPreviousPage, target, items]);

	useFollowContentGrowth(viewport, followingLatest);
	const attachViewport = useCallback((element: HTMLDivElement | null) => {
		viewport.current = element;
		if (!element) return;
		const stopKeepingFoot = keepFootInView(element);
		return () => {
			stopKeepingFoot();
			viewport.current = null;
		};
	}, []);

	// Reading back from here: new messages no longer pull the chat to its foot.
	function leaveLatest() {
		followingLatest.current = false;
		positionedAtLatest.current = true;
	}

	function holdPosition(element: HTMLElement) {
		leaveLatest();
		lastScrollTop.current = element.scrollTop;
		setFootInView(atLatest(element));
	}

	function onScroll(event: UIEvent<HTMLDivElement>) {
		const element = event.currentTarget;
		const atFoot = atLatest(element);
		const last = lastScrollTop.current;
		const movedUp = last !== undefined && element.scrollTop < last;
		const movedDown = last === undefined || element.scrollTop > last;
		// A jump can end within the tolerance. Only moving farther down resumes following.
		if (atFoot && movedDown) followingLatest.current = !messages.hasPreviousPage;
		// The first scroll reported is the log's own to its foot. More can have been drawn below by
		// then, so not being at the foot doesn't mean the viewer left it.
		else if (!atFoot && movedUp) followingLatest.current = false;
		lastScrollTop.current = element.scrollTop;
		setFootInView(atFoot);
	}

	function revealAction(action: HTMLElement, footerTop: number | undefined) {
		const element = viewport.current;
		if (!element) return;
		const frame = element.getBoundingClientRect();
		const top = frame.top + Number.parseFloat(getComputedStyle(element).paddingTop);
		const bottom = footerTop ?? frame.bottom;
		const box = action.getBoundingClientRect();
		// Scroll positions can round to whole pixels while the actions sit between pixels.
		if (box.top > top - 1 && box.bottom < bottom + 1) return;
		const centered = Math.max(0, (bottom - top - box.height) / 2);
		element.scrollTop += box.top - top - centered;
		if (element.scrollTop < element.scrollHeight - element.clientHeight) holdPosition(element);
	}

	function scrollToMessage(messageId: string, offsetPx: number) {
		const element = viewport.current;
		const row = element && elementOf(element, { kind: "message", messageId });
		if (!element || !row) return;
		const top = Math.max(
			0,
			Math.min(
				element.scrollHeight - element.clientHeight,
				scrollTopPlacing(element, row, offsetPx),
			),
		);
		if (top < element.scrollTop) leaveLatest();
		element.scrollTo({ top, behavior: matchesMedia(REDUCED_MOTION) ? "instant" : "smooth" });
	}

	function scrollToLatest() {
		if (!viewport.current) return;
		openLatest();
		followingLatest.current = true;
		positionedAtLatest.current = false;
		requestAnimationFrame(() => {
			const element = viewport.current;
			if (!element) return;
			element.scrollTo({
				top: element.scrollHeight,
				behavior: matchesMedia(REDUCED_MOTION) ? "instant" : "smooth",
			});
		});
	}

	function scrollToLatestFrom(control: HTMLElement) {
		if (control.contains(document.activeElement)) setHandingFocusToLatest(true);
		scrollToLatest();
	}

	return {
		attachViewport,
		viewport,
		onScroll,
		latestInView:
			messages.isSuccess &&
			!messages.hasPreviousPage &&
			footInView &&
			(!target || jump.reached !== undefined),
		footInView,
		settledAtLatest,
		scrollToLatest,
		scrollToLatestFrom,
		revealAction,
		scrollToMessage,
		loadOlder,
		pointedOut: jump.pointedOut,
		missingPoint: messages.isSuccess && !shown ? target?.point : undefined,
	};
}

function atLatest(element: HTMLElement): boolean {
	return (
		element.scrollHeight - element.scrollTop - element.clientHeight < LATEST_IN_VIEW_TOLERANCE_PX
	);
}

/** One request to go somewhere in the log. Asking again for the same place is a new request. */
export interface JumpTarget {
	point: ChatLogPoint;
}

/**
 * Where to go: what the chat was opened at, until a reply's quote asks for
 * a message, and again whenever the chat is opened at somewhere new.
 */
export function useChatLogTarget(focus: ChatLogPoint | undefined) {
	const [target, setTarget] = useState(() => jumpTargetOf(focus));
	const [openedAt, setOpenedAt] = useState(focus?.messageId);
	if (focus?.messageId !== openedAt) {
		setOpenedAt(focus?.messageId);
		setTarget(jumpTargetOf(focus));
	}
	return {
		target,
		jumpTo: (messageId: string) => setTarget({ point: { kind: "message", messageId } }),
		openLatest: () => setTarget(undefined),
	};
}

function jumpTargetOf(point: ChatLogPoint | undefined): JumpTarget | undefined {
	return point ? { point } : undefined;
}

function isLoaded(items: readonly ChatMessageItem[], point: ChatLogPoint): boolean {
	return messagesIn(items).some((message) => message.id === point.messageId);
}

function elementOf(viewport: HTMLElement, point: ChatLogPoint): HTMLElement | undefined {
	return [...messageRowsIn(viewport)].find(
		(candidate) => candidate.dataset.messageId === point.messageId,
	);
}

/**
 * Centres the target once its row is drawn, moves focus to it and points it out briefly.
 * Each request moves the viewer once, so they can scroll away after the jump.
 */
export function useJumpToPoint({
	target,
	shown,
	ready,
	viewport,
	onJumped,
}: {
	target: JumpTarget | undefined;
	/** Whether the target is among the items loaded. */
	shown: boolean;
	ready: boolean;
	viewport: RefObject<HTMLDivElement | null>;
	onJumped: (element: HTMLElement) => void;
}): {
	pointedOut: ChatLogPoint | undefined;
	reached: ChatLogPoint | undefined;
} {
	const [pointedOut, setPointedOut] = useState<ChatLogPoint>();
	const [reached, setReached] = useState<JumpTarget>();
	const jumpedTo = useEffectEvent(onJumped);
	useEffect(() => {
		if (!target || !shown || !ready || reached === target) return;
		// In the next frame, after the scroll event from the chat's first move to its
		// foot, which would otherwise say the chat is following its latest again.
		const frame = requestAnimationFrame(() => {
			const element = viewport.current;
			const row = element && elementOf(element, target.point);
			if (!element || !row) return;
			centreIn(element, row);
			focusRow(row);
			jumpedTo(element);
			setPointedOut(target.point);
			setReached(target);
		});
		return () => cancelAnimationFrame(frame);
	}, [target, shown, ready, viewport, reached]);
	useEffect(() => {
		if (!pointedOut) return;
		const fade = setTimeout(() => setPointedOut(undefined), POINTED_OUT_MS);
		return () => clearTimeout(fade);
	}, [pointedOut]);
	return {
		pointedOut,
		reached: shown && reached === target ? reached?.point : undefined,
	};
}

/**
 * Scrolls `scroller` alone so `row` sits in its middle. `scrollIntoView` would
 * also scroll every box around it, such as the app's frame, which is clipped
 * rather than meant to scroll, and leave the whole page shifted up.
 */
function centreIn(scroller: HTMLElement, row: HTMLElement) {
	const frame = scroller.getBoundingClientRect();
	const box = row.getBoundingClientRect();
	scroller.scrollTop = scrollTopPlacing(scroller, row, (frame.height - box.height) / 2);
}

/** Where `scroller` scrolls to for `row` to sit `offsetPx` below its top. */
function scrollTopPlacing(scroller: HTMLElement, row: HTMLElement, offsetPx: number): number {
	return (
		scroller.scrollTop +
		row.getBoundingClientRect().top -
		scroller.getBoundingClientRect().top -
		offsetPx
	);
}

/** Moves the focus to `row` without scrolling, as the log places its rows itself. */
function focusRow(row: HTMLElement) {
	row.tabIndex = -1;
	row.focus({ preventScroll: true });
}

/** The rows the log draws its messages as, each carrying its message's id. */
function messageRowsIn(viewport: HTMLElement): NodeListOf<HTMLElement> {
	return viewport.querySelectorAll<HTMLElement>("[data-message-id]");
}

/** Where a message's row is against the part of the log in view. */
export type MessagePlace = "above" | "visible" | "below";

/**
 * Where each message `messageIds` names is against the part of the log in
 * view, from `topInsetPx` below its top, such as below what the header
 * covers, followed as it scrolls. A row can be drawn afresh as others load
 * around it, so the rows are found again whenever `loadedIds` changes.
 */
export function useMessagePlaces(
	viewport: RefObject<HTMLDivElement | null>,
	/** The ids of the messages to follow, space-separated. */
	messageIds: string,
	/** The ids of all the messages loaded, space-separated. */
	loadedIds: string,
	topInsetPx: number,
): ReadonlyMap<string, MessagePlace> {
	const [places, setPlaces] = useState<ReadonlyMap<string, MessagePlace>>(() => new Map());
	// biome-ignore lint/correctness/useExhaustiveDependencies: `loadedIds` finds the rows again whenever messages load.
	useEffect(() => {
		const element = viewport.current;
		if (!element) return;
		const followed = new Set(messageIds.split(" "));
		const rows = [...messageRowsIn(element)].filter((row) =>
			followed.has(row.dataset.messageId ?? ""),
		);
		const found = new Map<string, MessagePlace>();
		const observer = new IntersectionObserver(
			(entries) => {
				for (const entry of entries) {
					const id = (entry.target as HTMLElement).dataset.messageId;
					if (id) found.set(id, placeOf(entry));
				}
				setPlaces(new Map(found));
			},
			{ root: element, rootMargin: `${-topInsetPx}px 0px 0px 0px` },
		);
		const observeRows = () => {
			for (const row of rows) {
				observer.unobserve(row);
				observer.observe(row);
			}
		};
		observeRows();
		// The observer reports a row only as it crosses into or out of view, so a
		// scroll further than the view is tall can carry a row past it unreported.
		// Observed again, every row is reported where it is now.
		let scrolledFrom = element.scrollTop;
		const onScroll = () => {
			if (Math.abs(element.scrollTop - scrolledFrom) >= element.clientHeight - topInsetPx) {
				observeRows();
			}
			scrolledFrom = element.scrollTop;
		};
		element.addEventListener("scroll", onScroll, { passive: true });
		return () => {
			element.removeEventListener("scroll", onScroll);
			observer.disconnect();
		};
	}, [viewport, messageIds, loadedIds, topInsetPx]);
	return places;
}

function placeOf(entry: IntersectionObserverEntry): MessagePlace {
	if (entry.isIntersecting) return "visible";
	return entry.boundingClientRect.top < (entry.rootBounds?.top ?? 0) ? "above" : "below";
}
