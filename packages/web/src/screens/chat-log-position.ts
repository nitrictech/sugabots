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

/**
 * A place in a chat's log to go to: a message, or an automation's run, by
 * its chat, where its feed shows it, as its result or as how it went.
 */
export type ChatLogPoint =
	| { kind: "message"; messageId: string }
	| { kind: "run"; runChatId: string };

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
	/** Whether the log has reached its latest since it opened; on a phone it is hidden until then. */
	settledAtLatest: boolean;
	/** Goes to the latest message, and follows new ones from there. */
	scrollToLatest: () => void;
	/**
	 * Glides, or moves at once for a viewer who asks for less motion, until the
	 * message `messageId` sits `offsetPx` below the log's top. Leaving the
	 * latest message this way stops new ones pulling the chat to its foot.
	 */
	scrollToMessage: (messageId: string, offsetPx: number) => void;
	/** Loads the next older page, keeping the messages in view where they are. */
	loadOlder: () => Promise<void>;
	/** What was just jumped to, pointed out for a moment. */
	pointedOut: ChatLogPoint | undefined;
	/** What was last jumped to, such as the run the chat was opened at. */
	reached: ChatLogPoint | undefined;
	/** Whether the point reached by the current jump is still in view. */
	isReachedInView: () => boolean;
	/** A linked message or run absent from its chat. */
	missingPoint: ChatLogPoint | undefined;
}

/**
 * Keeps a chat's log at its latest message: opened there, and following each
 * new one while the viewer stays at the foot, until they scroll up or jump
 * away to a linked message, a run, or a quoted message.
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
	const [latestInView, setLatestInView] = useState(true);

	useLayoutEffect(() => {
		const element = viewport.current;
		if (!latestItemRevision || !element) return;
		if (!positionedAtLatest.current || followingLatest.current) {
			element.scrollTop = element.scrollHeight;
			positionedAtLatest.current = true;
		}
		setLatestInView(!messages.hasPreviousPage && atLatest(element));
	}, [latestItemRevision, messages.hasPreviousPage]);

	const loadOlder = () => loadOlderKeepingPlace(viewport.current, messages.fetchNextPage);

	const settledAtLatest = useSettledAtLatest(viewport, followingLatest, !messages.isPending);
	const shown = target !== undefined && isLoaded(items, target.point);
	const jump = useJumpToPoint({
		target,
		shown,
		ready: logReady && messages.isSuccess && settledAtLatest,
		viewport,
		onJumped: (element) => {
			leaveLatest();
			lastScrollTop.current = element.scrollTop;
			setLatestInView(!messages.hasPreviousPage && atLatest(element));
		},
	});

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

	function onScroll(event: UIEvent<HTMLDivElement>) {
		const element = event.currentTarget;
		const atFoot = atLatest(element);
		const last = lastScrollTop.current;
		const movedUp = last !== undefined && element.scrollTop < last;
		// Moving up near the foot leaves following as it was, as a glide away from the latest starts there.
		if (atFoot && !movedUp) followingLatest.current = !messages.hasPreviousPage;
		else if (!atFoot && (last === undefined || movedUp)) followingLatest.current = false;
		lastScrollTop.current = element.scrollTop;
		setLatestInView(atFoot && !messages.hasPreviousPage);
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
		if (!atLatest(element, top)) leaveLatest();
		element.scrollTo({ top, behavior: matchesMedia(REDUCED_MOTION) ? "instant" : "smooth" });
	}

	function scrollToLatest() {
		if (!viewport.current) return;
		openLatest();
		followingLatest.current = true;
		positionedAtLatest.current = false;
		requestAnimationFrame(() => {
			if (viewport.current) viewport.current.scrollTop = viewport.current.scrollHeight;
		});
	}

	function isReachedInView() {
		const element = viewport.current;
		if (!element || !jump.reached) return false;
		const row = elementOf(element, jump.reached);
		if (!row || row.checkVisibility?.({ visibilityProperty: true }) === false) return false;
		const frame = element.getBoundingClientRect();
		const box = row.getBoundingClientRect();
		return box.bottom >= frame.top && box.top <= frame.bottom;
	}

	return {
		attachViewport,
		viewport,
		onScroll,
		latestInView:
			messages.isSuccess &&
			!messages.hasPreviousPage &&
			latestInView &&
			(!target || jump.reached !== undefined),
		settledAtLatest,
		scrollToLatest,
		scrollToMessage,
		loadOlder,
		pointedOut: jump.pointedOut,
		reached: jump.reached,
		isReachedInView,
		missingPoint: messages.isSuccess && !shown ? target?.point : undefined,
	};
}

function atLatest(element: HTMLElement, scrollTop = element.scrollTop): boolean {
	return element.scrollHeight - scrollTop - element.clientHeight < LATEST_IN_VIEW_TOLERANCE_PX;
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
	const [openedAt, setOpenedAt] = useState(focus && pointKey(focus));
	if ((focus && pointKey(focus)) !== openedAt) {
		setOpenedAt(focus && pointKey(focus));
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

/** The same for the same place, so the address opening it again is not a new request. */
function pointKey(point: ChatLogPoint): string {
	return point.kind === "message" ? `message:${point.messageId}` : `run:${point.runChatId}`;
}

/** Whether `point` is among `items`: the message, or the run's result or the run itself. */
function isLoaded(items: readonly ChatMessageItem[], point: ChatLogPoint): boolean {
	if (point.kind === "message") {
		return messagesIn(items).some((message) => message.id === point.messageId);
	}
	return items.some((item) =>
		item.kind === "message"
			? item.message.automationResultOf?.chatId === point.runChatId
			: item.kind === "run" && item.chatId === point.runChatId,
	);
}

/**
 * The element the log draws `point` as: a message by its id; a run by its
 * chat, on its result or on the line saying how it went.
 */
function elementOf(viewport: HTMLElement, point: ChatLogPoint): HTMLElement | undefined {
	if (point.kind === "message") {
		return [...messageRowsIn(viewport)].find(
			(candidate) => candidate.dataset.messageId === point.messageId,
		);
	}
	return [...viewport.querySelectorAll<HTMLElement>("[data-run-chat-id]")].find(
		(candidate) => candidate.dataset.runChatId === point.runChatId,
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
			row.tabIndex = -1;
			row.focus({ preventScroll: true });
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

/** The rows the log draws its messages as, each carrying its message's id. */
function messageRowsIn(viewport: HTMLElement): NodeListOf<HTMLElement> {
	return viewport.querySelectorAll<HTMLElement>("[data-message-id]");
}

/** Where a message's row is against the part of the log in view. */
export type MessagePlace = "above" | "visible" | "below";

/**
 * Where each message `messageIds` names is against the part of the log in
 * view, below the `headerOverlapPx` the header covers, followed as it scrolls.
 * A row can be drawn afresh as others load around it, so the rows are found
 * again whenever `loadedIds` changes.
 */
export function useMessagePlaces(
	viewport: RefObject<HTMLDivElement | null>,
	/** The ids of the messages to follow, space-separated. */
	messageIds: string,
	/** The ids of all the messages loaded, space-separated. */
	loadedIds: string,
	headerOverlapPx: number,
): ReadonlyMap<string, MessagePlace> {
	const [places, setPlaces] = useState<ReadonlyMap<string, MessagePlace>>(() => new Map());
	// biome-ignore lint/correctness/useExhaustiveDependencies: `loadedIds` finds the rows again whenever messages load.
	useEffect(() => {
		const element = viewport.current;
		if (!element) return;
		const followed = new Set(messageIds.split(" "));
		const found = new Map<string, MessagePlace>();
		const observer = new IntersectionObserver(
			(entries) => {
				for (const entry of entries) {
					const id = (entry.target as HTMLElement).dataset.messageId;
					if (id) found.set(id, placeOf(entry));
				}
				setPlaces(new Map(found));
			},
			{ root: element, rootMargin: `${-headerOverlapPx}px 0px 0px 0px` },
		);
		for (const row of messageRowsIn(element)) {
			if (followed.has(row.dataset.messageId ?? "")) observer.observe(row);
		}
		return () => observer.disconnect();
	}, [viewport, messageIds, loadedIds, headerOverlapPx]);
	return places;
}

function placeOf(entry: IntersectionObserverEntry): MessagePlace {
	if (entry.isIntersecting) return "visible";
	return entry.boundingClientRect.top < (entry.rootBounds?.top ?? 0) ? "above" : "below";
}
