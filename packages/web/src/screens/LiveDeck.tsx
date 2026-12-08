import { DECK_IMAGE_TYPES, imageTypeOf, MAX_FILE_IMAGE_BYTES } from "@sugabots/contracts";
import { holdsSuggestion } from "@sugabots/contracts/live-document";
import { layoutOf } from "@sugabots/contracts/live-slides";
import type { SlideLayout } from "@sugabots/contracts/slide-layouts";
import { DOMSerializer, type Node } from "@tiptap/pm/model";
import type { EditorState, Transaction } from "@tiptap/pm/state";
import { type Editor, useEditorState } from "@tiptap/react";
import { yUndoPluginKey } from "@tiptap/y-tiptap";
import {
	ChevronDown,
	ChevronLeft,
	ChevronRight,
	LayoutTemplate,
	SquarePlus,
	X,
} from "lucide-react";
import {
	type ReactNode,
	type RefObject,
	useCallback,
	useEffect,
	useEffectEvent,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { createPortal } from "react-dom";
import {
	addImage,
	addImageBox,
	addSlide,
	addTableBox,
	addTextBox,
	type BoxPos,
	canResetLayout,
	changeLayout,
	type ImageSize,
	LAYOUT_NAMES,
	moveSlideTo,
	removeSlide,
	resetLayout,
	type SlidePoint,
	type SlidePos,
	selectSlide,
	setSlideSkipped,
	slideIndexAt,
	slideIndexIn,
	slidesOf,
	whereFollowedBoxIs,
	whereFollowedSlideIs,
} from "@/lib/deck.ts";
import { failureMessage } from "@/lib/failure.ts";
import { keepFileImage } from "@/lib/files.ts";
import { type FollowedNode, followNode, keyOfFollowedNode } from "@/lib/followed-node.ts";
import { SIDE_BY_SIDE, useMediaQuery } from "@/lib/media.ts";
import {
	importPowerPointFile,
	MAX_IMPORTED_SLIDES,
	type PowerPointImported,
} from "@/lib/powerpoint-import.ts";
import {
	type PendingSuggestion,
	pendingSuggestions,
	settlingSuggestion,
} from "@/lib/suggestions.ts";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@/ui/dropdown-menu.tsx";
import { IconButton } from "@/ui/icon-button.tsx";
import { BoxOutlines } from "./box-outlines.tsx";
import { DeckPresent } from "./DeckPresent.tsx";
import { boxPreviewOf, deckStage, drawnSlideBody, slideInView } from "./deck-stage.ts";
import { FileChatSuggestions } from "./FileChatSuggestions.tsx";
import { LayoutPicker } from "./LayoutPicker.tsx";
import { LiveDocumentText } from "./live-document-text.tsx";
import {
	EditorBar,
	type ImportedFileKind,
	imagesLeftOutInWords,
	type LiveEditing,
	type Present,
	SLIDE_SHOWN,
	useFileImport,
	useLiveEditor,
	useOthers,
} from "./live-editor.tsx";
import { Notice, OutOfDateNotice } from "./live-editor-notices.tsx";
import { type Asking, EditorOverlays, SuggestionCard } from "./live-editor-overlays.tsx";
import { SlideStrip } from "./SlideStrip.tsx";
import { fitSlideText } from "./slide-drawing.tsx";
import { NEW_BOXES, type NewBoxKind, useSlideMenu } from "./slide-menu.tsx";

interface DeckEditing extends LiveEditing {
	onPresent: (present: Present | undefined) => void;
}

/**
 * A deck being edited with everyone else who has it open, members and bots,
 * as a markdown file is: what anyone types appears for all of them, and it
 * saves as it goes. Its slides are in a strip beside the stage, which shows
 * the slide being edited, with its notes under it.
 */
export function LiveDeck(props: DeckEditing) {
	return (
		<div className="relative flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-list">
			<DeckEditor key={props.joined.file.id} {...props} />
		</div>
	);
}

function DeckEditor({ joined, ...props }: DeckEditing) {
	// What the stage draws under the slide's body, inside the editor, is put in this.
	const [underSlide, setUnderSlide] = useState<HTMLElement>();
	const addImageToBox = useRef<(boxPos: BoxPos, file: File | undefined) => void>(undefined);
	const [extensions] = useState(() => [
		deckStage({
			// The editor draws it while it updates, which may be while React renders.
			onUnderSlide: (change) => queueMicrotask(() => setUnderSlide(change)),
			onAddImage: joined.readOnly
				? undefined
				: (boxPos, file) => addImageToBox.current?.(boxPos, file),
		}),
	]);
	const { editor, slashKeys, outOfDate } = useLiveEditor({
		joined,
		title: props.title,
		as: props.as,
		onEditTooLarge: props.onEditTooLarge,
		extensions,
		className: "live-deck",
	});
	if (!editor) return null;
	return (
		<DeckView
			editor={editor}
			joined={joined}
			{...props}
			slashKeys={slashKeys}
			outOfDate={outOfDate}
			underSlide={underSlide}
			addImageToBox={addImageToBox}
		/>
	);
}

/** The deck's editor once it is up: the strip of slides, and the stage with the slide being edited. */
function DeckView({
	editor,
	joined,
	title,
	as,
	bot,
	onPresent,
	onImport,
	presenceSlot,
	statusSlot,
	suggestionsInChat,
	slashKeys,
	outOfDate,
	underSlide,
	addImageToBox,
}: DeckEditing & {
	editor: Editor;
	slashKeys: Parameters<typeof EditorOverlays>[0]["slashKeys"];
	outOfDate: boolean;
	/** Drawn under the body of the slide on the stage, inside the editor (see `deck-stage.ts`). */
	underSlide: HTMLElement | undefined;
	/** Where the stage asks for an image for a slide's empty image box. */
	addImageToBox: RefObject<((boxPos: BoxPos, file: File | undefined) => void) | undefined>;
}) {
	const { provider, file } = joined;
	const fileId = file.id;
	const others = useOthers(provider);
	const deck = useEditorState({
		editor,
		selector: ({ editor: current }) => {
			const { state } = current;
			const inView = slideInView(state);
			const slide = slidesOf(state.doc)[inView];
			return {
				doc: state.doc,
				current: inView,
				// The slide in view, to follow through others' changes: taken from the same state as
				// the document, so the two always agree.
				followed: slide && followNode(state, slide.pos),
			};
		},
		equalityFn: (before, after) => before.doc === after?.doc && before.current === after.current,
	});
	const current = deck.current;
	// The others are told which slide this member has in front of them (see `SlideStrip`).
	useEffect(() => {
		provider.awareness?.setLocalStateField(SLIDE_SHOWN, current);
	}, [provider, current]);
	const serializer = useMemo(() => DOMSerializer.fromSchema(editor.schema), [editor]);
	const page = useRef<HTMLDivElement>(null);
	// The positioned element holding the editor, and over it the outlines of the slide's boxes.
	const stage = useRef<HTMLDivElement>(null);
	const text = useRef<HTMLElement>(null);
	const [asking, setAsking] = useState<Asking>();
	const images = useImageAdding(editor, fileId);
	useEffect(() => {
		addImageToBox.current = images.addToBox;
	});
	const [presenting, setPresenting] = useState<number>();
	useEffect(() => {
		onPresent(() => setPresenting(slideInView(editor.state)));
		return () => onPresent(undefined);
	}, [editor, onPresent]);
	const importPowerPoint = useCallback(
		async (editing: Editor, file: File, signal: AbortSignal) =>
			leftOutInWords(
				await importPowerPointFile(editing, file, (image) => keepFileImage(fileId, image), signal),
			),
		[fileId],
	);
	useFileImport({
		editor,
		joined,
		outOfDate,
		onImport,
		importFile: importPowerPoint,
		kind: POWERPOINT_FILE,
	});
	const slides = slidesOf(deck.doc);
	const shown = slides[current];
	const overflowing = useFittedStage(editor, stage, shown?.pos, shown?.node);
	const suggestions = useSlideSuggestions(
		editor,
		shown && { from: shown.pos, to: shown.pos + shown.node.nodeSize },
	);
	const pending = outOfDate || !editor.isEditable ? [] : suggestions;
	const pageWidth = useWidth(page);
	const beside = pending.length > 0 && pageWidth >= CARDS_BESIDE_MIN_PAGE_PX;
	const sideBySide = useMediaQuery(SIDE_BY_SIDE);
	const finePointer = useMediaQuery(FINE_POINTER);
	const editable = !outOfDate && editor.isEditable;
	// Moved, resized and deleted from their outlines and the slide's menu from Tailwind's `md`, as the strip's slides are dragged.
	const boxesEditable = shown !== undefined && editable && sideBySide;
	/**
	 * Adds a box of `kind` to `slide`, its top left corner at `at`, or,
	 * without it, where a box with no place said goes: for text or a table at
	 * once, with the caret in it, returning `true` for the editor to take the
	 * focus so the member can type there; for an image, once the member has
	 * picked one and it has uploaded.
	 */
	function addBoxTo(slide: FollowedNode, kind: NewBoxKind, at: SlidePoint | undefined): boolean {
		if (kind === "image") {
			images.addAsBox(slide, at);
			return false;
		}
		const add = kind === "text" ? addTextBox : addTableBox;
		const slidePos = whereFollowedSlideIs(editor.state.doc, slide);
		const adding = slidePos === undefined ? undefined : add(editor.state, slidePos, at);
		if (!adding || !editor.isEditable) return false;
		editor.view.dispatch(adding);
		return true;
	}
	/** Whether the Add to slide menu added a box to type in, which takes the focus once the menu closes. */
	const typeInAddedBox = useRef(false);
	const slideMenu = useSlideMenu(editor, {
		slide: shown,
		editable,
		boxesEditable,
		onAddBox: (slide, kind, at) => {
			if (addBoxTo(slide, kind, at)) editor.view.focus();
		},
	});
	if (!shown) return null;
	const change = (transaction: Transaction | undefined) => {
		if (transaction && editor.isEditable) editor.view.dispatch(transaction);
	};
	/** `index`, a slide's place in the strip or the pager, as the index of the slide there now, if there is one. */
	const slideNumbered = (index: number) => slideIndexIn(editor.state.doc, index);
	const settle = (suggestionId: string, how: "accept" | "reject") =>
		settlingSuggestion(suggestionId, how)(editor.state, editor.view.dispatch);
	const cards = (shape: "card" | "bar") =>
		pending.map((suggestion) => (
			<SuggestionCard
				key={suggestion.id}
				suggestion={suggestion}
				shape={shape}
				onAccept={() => settle(suggestion.id, "accept")}
				onUndo={() => settle(suggestion.id, "reject")}
			/>
		));
	function select(index: number) {
		const slide = slideNumbered(index);
		const selecting = slide === undefined ? undefined : selectSlide(editor.state, slide);
		if (selecting) editor.view.dispatch(selecting);
		// On a touch screen the keyboard would cover the slide just picked.
		if (!window.matchMedia(COARSE_POINTER).matches) editor.view.focus();
		page.current?.scrollTo({ top: 0 });
	}
	function resetShownLayout() {
		const resetting = resetLayout(editor.state, current);
		if (resetting) editor.view.dispatch(resetting);
	}
	const followedShown = deck.followed;
	return (
		<>
			<EditorBar
				editor={editor}
				provider={provider}
				others={others}
				noun="deck"
				presenceSlot={presenceSlot}
				statusSlot={statusSlot}
			/>
			{suggestionsInChat && editable && (
				<FileChatSuggestions
					editor={editor}
					inChat={suggestionsInChat}
					onSettle={settle}
					onShow={({ from }) => select(slideIndexAt(editor.state.doc, from))}
				/>
			)}
			{outOfDate && <OutOfDateNotice noun="deck" />}
			{images.notice && (
				<DismissibleNotice onDismiss={images.dismiss}>{images.notice}</DismissibleNotice>
			)}
			{slideMenu.notice && (
				<DismissibleNotice onDismiss={slideMenu.dismissNotice}>
					{slideMenu.notice}
				</DismissibleNotice>
			)}
			<div className="flex min-h-0 flex-1 max-md:flex-col-reverse">
				<SlideStrip
					editor={editor}
					current={current}
					others={others}
					serializer={serializer}
					editable={editable}
					onSelect={select}
					onAdd={(layout) => {
						change(addSlide(editor.state, current, layout));
						// As a suggestion the selection lands after what was added, so the new slide is chosen again.
						select(current + 1);
					}}
					onMove={(fromIndex, toIndex) => {
						const [from, to] = [slideNumbered(fromIndex), slideNumbered(toIndex)];
						if (from === undefined || to === undefined) return;
						const moving = moveSlideTo(editor.state, from, to);
						if (!moving || !editor.isEditable) return;
						editor.view.dispatch(moving);
						select(to);
					}}
					onSkip={(index, skipped) => {
						const slide = slideNumbered(index);
						if (slide !== undefined) change(setSlideSkipped(editor.state, slide, skipped));
					}}
					onRemove={(index) => {
						const slide = slideNumbered(index);
						if (slide !== undefined) change(removeSlide(editor.state, slide));
					}}
				/>
				<div ref={page} className="relative min-h-0 min-w-0 flex-1 overflow-y-auto">
					<div className="flex justify-center gap-6 px-8 pt-4 pb-8 max-md:px-4 max-md:pt-1">
						<section
							aria-label="Current slide"
							className="flex w-full min-w-0 max-w-slide flex-col gap-3"
						>
							<div className="flex items-center gap-2">
								{editable && (
									<LayoutPicker
										heading="Change layout"
										current={layoutOf(shown.node)}
										unavailable={
											holdsSuggestion(shown.node)
												? "Accept or undo the suggestions on this slide to change its layout."
												: undefined
										}
										onPick={(layout: SlideLayout) =>
											change(changeLayout(editor.state, current, layout))
										}
										onReset={canResetLayout(shown.node) ? resetShownLayout : undefined}
										className="focus-ring inline-flex h-8 min-w-0 items-center gap-1.5 rounded-sm px-2 text-soft-foreground text-xs transition-colors hover:bg-hover data-popup-open:bg-hover max-md:h-11 max-md:text-sm"
									>
										<LayoutTemplate aria-hidden size={16} strokeWidth={1.75} />
										{/* Cut short where a phone is too narrow for it beside the pager. */}
										<span className="truncate">{LAYOUT_NAMES[layoutOf(shown.node)]}</span>
										<ChevronDown aria-hidden size={12} className="text-subtle-foreground" />
									</LayoutPicker>
								)}
								{editable && (
									<DropdownMenu>
										<IconButton
											label="Add to slide"
											variant="bar"
											render={<DropdownMenuTrigger />}
											className="size-8 data-popup-open:bg-chip max-md:size-11"
										>
											<SquarePlus aria-hidden size={16} strokeWidth={1.75} />
										</IconButton>
										<DropdownMenuContent
											className="min-w-40"
											// Where the menu gives the focus back as it closes: its button, unless it added a box to type in.
											finalFocus={() => {
												if (!typeInAddedBox.current) return true;
												typeInAddedBox.current = false;
												// The editor's own focus, which puts the browser's caret where the editor's is, as focusing its element alone may not.
												editor.view.focus();
												return false;
											}}
										>
											{NEW_BOXES.map(({ kind, name, Icon }) => (
												<DropdownMenuItem
													key={kind}
													// Straight from the click, as a browser opens its file picker only in answer to one.
													onClick={() => {
														typeInAddedBox.current =
															followedShown !== undefined &&
															addBoxTo(followedShown, kind, undefined);
													}}
												>
													<Icon aria-hidden />
													{name}
												</DropdownMenuItem>
											))}
										</DropdownMenuContent>
									</DropdownMenu>
								)}
								<span className="flex-1" />
								<SlidePager current={current} total={slides.length} onSelect={select} />
							</div>
							<div ref={stage} className="relative" {...slideMenu.stageProps}>
								<LiveDocumentText
									editor={editor}
									ref={text}
									className="min-w-0"
									page={page}
									askBoxOpen={asking !== undefined}
								/>
								{/* Only for a fine pointer: a touch drag is no move, and on a touch screen the outlines would take taps near a box's edge. */}
								{boxesEditable && finePointer && deck.followed && (
									<BoxOutlines
										// Its boxes are known by their place on the slide, which means nothing on another. The
										// slide is known by itself, not by its place in the deck, which others' changes shift.
										key={keyOfFollowedNode(deck.followed)}
										editor={editor}
										slide={shown}
										stage={stage}
										menuFor={slideMenu.box}
									/>
								)}
							</div>
						</section>
						{beside && (
							<CardsBeside editor={editor} pending={pending}>
								{cards("card")}
							</CardsBeside>
						)}
					</div>
					{editor.isEditable && (
						<EditorOverlays
							editor={editor}
							provider={provider}
							page={page}
							slashKeys={slashKeys}
							editable={editable}
							bot={bot}
							title={title}
							memberId={as.id}
							asking={asking}
							onAskingChange={setAsking}
							blockHandle={false}
						/>
					)}
				</div>
			</div>
			{underSlide &&
				createPortal(
					<>
						{overflowing && (
							<p role="status" className="slide-overflow">
								This slide has more than fits. Shorten it or split it into two slides.
							</p>
						)}
						{!beside && pending.length > 0 && (
							<div className="flex flex-col gap-2">{cards("bar")}</div>
						)}
					</>,
					underSlide,
				)}
			{presenting !== undefined && (
				<DeckPresent
					editor={editor}
					title={title}
					startAt={presenting}
					onExit={(at) => {
						setPresenting(undefined);
						select(at);
					}}
				/>
			)}
			{images.picker}
			{slideMenu.menu}
		</>
	);
}

const COARSE_POINTER = "(pointer: coarse)";

/** A mouse, a touchpad or a pen: a pointer that can grab a box's edge. */
const FINE_POINTER = "(pointer: fine)";

/** Something the member should know about the deck, across the top of it until they dismiss it. */
function DismissibleNotice({
	onDismiss,
	children,
}: {
	onDismiss: () => void;
	children: ReactNode;
}) {
	return (
		<Notice>
			<span className="min-w-0 flex-1">{children}</span>
			<IconButton label="Dismiss" onClick={onDismiss}>
				<X aria-hidden />
			</IconButton>
		</Notice>
	);
}

/**
 * Which slide is on the stage, written "2 / 3" and read out as "Slide 2 of
 * 3", between buttons that put the slide before it or after it there.
 */
function SlidePager({
	current,
	total,
	onSelect,
}: {
	/** The slide on the stage, by its place in the deck. */
	current: number;
	/** How many slides the deck has. */
	total: number;
	onSelect: (index: number) => void;
}) {
	return (
		<div className="inline-flex h-8 shrink-0 items-center rounded-sm border border-border-strong px-0.5 text-muted-foreground text-xs max-md:h-11 max-md:text-sm">
			<IconButton
				label="Previous slide"
				disabled={current === 0}
				onClick={() => onSelect(current - 1)}
				className={PAGER_BUTTON}
			>
				<ChevronLeft aria-hidden />
			</IconButton>
			<span className="px-1 tabular-nums">
				<span aria-hidden>
					{current + 1} / {total}
				</span>
				<span className="sr-only">
					Slide {current + 1} of {total}
				</span>
			</span>
			<IconButton
				label="Next slide"
				disabled={current === total - 1}
				onClick={() => onSelect(current + 1)}
				className={PAGER_BUTTON}
			>
				<ChevronRight aria-hidden />
			</IconButton>
		</div>
	);
}

/**
 * Merged over a pager's button: its corners one size under the pager's, so
 * its hover wash stays inside them; with no slide to go to it takes no hover
 * wash or tooltip; and on a phone it is sized for a thumb, as the layout's
 * button is.
 */
const PAGER_BUTTON = "rounded-xs disabled:pointer-events-none max-md:size-9 max-md:[&_svg]:size-4";

/** How wide the stage must be for the suggestions' cards to sit in a column beside the slide. */
const CARDS_BESIDE_MIN_PAGE_PX = 1000;

/**
 * Draws the text of the slide on the stage, the one starting at `slidePos`,
 * at the largest size at which it fits, as its drawings elsewhere are, each
 * time it changes, the stage changes width, or a box on it is drawn where a
 * drag has it, so the text fits the box as it is resized. Answers whether it
 * runs over even at the smallest.
 */
function useFittedStage(
	editor: Editor,
	stage: RefObject<HTMLDivElement | null>,
	slidePos: SlidePos | undefined,
	slide: Node | undefined,
) {
	const [overflowing, setOverflowing] = useState(false);
	const measure = useEffectEvent(() => {
		const element = stage.current;
		const body = slidePos === undefined ? undefined : drawnSlideBody(editor.view, slidePos);
		if (!element || !body || !slide) return;
		setOverflowing(fitSlideText(element, body, slide));
	});
	// biome-ignore lint/correctness/useExhaustiveDependencies: measured again whenever the slide changes.
	useLayoutEffect(() => measure(), [slidePos, slide]);
	useEffect(() => {
		const element = stage.current;
		if (!element) return;
		const remeasure = () => measure();
		const resized = new ResizeObserver(remeasure);
		resized.observe(element);
		element.addEventListener("load", remeasure, true);
		// Heard once the editor has drawn the transaction, so the dragged box is measured where it now is.
		let preview = boxPreviewOf(editor.state);
		const dragged = () => {
			const now = boxPreviewOf(editor.state);
			if (now === preview) return;
			preview = now;
			measure();
		};
		editor.on("transaction", dragged);
		return () => {
			resized.disconnect();
			element.removeEventListener("load", remeasure, true);
			editor.off("transaction", dragged);
		};
	}, [editor, stage]);
	return overflowing;
}

/** The suggestions waiting on the slide in `range`, or in it, in the order they appear. */
function useSlideSuggestions(editor: Editor, range: { from: number; to: number } | undefined) {
	return useEditorState({
		editor,
		selector: ({ editor: current }) =>
			range
				? pendingSuggestions(current.state.doc).filter(
						({ from, to }) => from < range.to && to > range.from,
					)
				: [],
		equalityFn: (before, after) => JSON.stringify(before) === JSON.stringify(after),
	});
}

/** How wide `element` is, kept up to date. */
function useWidth(element: RefObject<HTMLElement | null>) {
	const [width, setWidth] = useState(0);
	useEffect(() => {
		const observed = element.current;
		if (!observed) return;
		const resized = new ResizeObserver(() => setWidth(observed.clientWidth));
		resized.observe(observed);
		return () => resized.disconnect();
	}, [element]);
	return width;
}

/**
 * The suggestions' cards in a column beside the slide, each level with what
 * it would change, and under the card above where they would overlap.
 */
function CardsBeside({
	editor,
	pending,
	children,
}: {
	editor: Editor;
	pending: readonly PendingSuggestion[];
	children: ReactNode[];
}) {
	const column = useRef<HTMLElement>(null);
	const [tops, setTops] = useState<number[]>([]);
	useLayoutEffect(() => {
		const element = column.current;
		if (!element) return;
		const start = element.getBoundingClientRect().top;
		let free = 0;
		setTops(
			pending.map(({ from }) => {
				const top = Math.max(editor.view.coordsAtPos(from).top - start, free);
				free = top + CARD_HEIGHT_PX + CARD_GAP_PX;
				return top;
			}),
		);
	}, [editor, pending]);
	return (
		<aside ref={column} aria-label="Suggestions" className="relative w-64 shrink-0">
			{children.map((card, index) => (
				<div
					// biome-ignore lint/suspicious/noArrayIndexKey: each card is keyed by its suggestion inside.
					key={index}
					style={{ top: tops[index] ?? 0 }}
					className="absolute inset-x-0"
				>
					{card}
				</div>
			))}
		</aside>
	);
}

/** A card beside the slide: as tall as it gets, and the space kept between two. */
const CARD_HEIGHT_PX = 136;
const CARD_GAP_PX = 12;

/**
 * Where an image the member adds goes: into an empty image box, or onto a
 * slide, in a box of its own, its top left corner at `at`, or, without it,
 * where a box with no place said goes. Each is followed through anybody's
 * changes (see `followNode`).
 */
type ImageDestination =
	| { kind: "box"; box: FollowedNode }
	| { kind: "slide"; slide: FollowedNode; at: SlidePoint | undefined };

/** What the member is told when where an image was going is gone, before it uploads or once it has. */
const DESTINATION_GONE: Record<ImageDestination["kind"], string> = {
	box: "The image wasn't added. The box it was for was deleted.",
	slide: "The image wasn't added. The slide it was for was deleted.",
};

/**
 * Adding an image to a deck: into a slide's empty image box, from the picker
 * that `addToBox` opens with no file, or from a file dropped there; or onto a
 * slide, in a box of its own, from the picker `addAsBox` opens. An image the
 * browser can't decode is refused. Any other is kept for the deck as a Word
 * file's images are kept for a document, then put where it goes. Where it
 * goes is followed from the moment the image is asked for, through anybody's
 * changes meanwhile, as the member picks a file and as it uploads (see
 * `followNode`), and the member is told if it is gone just before the image
 * uploads or by the end.
 */
function useImageAdding(editor: Editor, fileId: string) {
	const [notice, setNotice] = useState<string>();
	const input = useRef<HTMLInputElement>(null);
	const pickingFor = useRef<ImageDestination>(undefined);
	const editable = () => !editor.isDestroyed && editor.isEditable;
	async function keep(destination: ImageDestination, file: File) {
		setNotice(undefined);
		try {
			if (file.size > MAX_FILE_IMAGE_BYTES) return setNotice(IMAGE_REFUSED);
			const bytes = new Uint8Array(await file.arrayBuffer());
			const type = imageTypeOf(bytes);
			if (!type) return setNotice(IMAGE_REFUSED);
			const decoded = await decodedImage(bytes, type);
			if (!decoded) return setNotice(IMAGE_UNREADABLE);
			if (!editable()) return;
			if (!isThere(editor.state.doc, destination)) {
				return setNotice(DESTINATION_GONE[destination.kind]);
			}
			const src = await keepFileImage(fileId, { type, bytes });
			if (!editable()) return;
			const alt = file.name.replace(/\.[^.]*$/, "");
			const adding = imageAdding(editor.state, destination, { ...decoded, src, alt });
			if (adding === "gone") return setNotice(DESTINATION_GONE[destination.kind]);
			if (adding) dispatchAsOwnUndoStep(editor, adding);
		} catch (failure) {
			setNotice(`The image wasn't added. ${failureMessage(failure)}.`);
		}
	}
	/** Asks for an image for `destination`: the file dropped, if one was, or one the member picks. */
	function askFor(destination: ImageDestination, file: File | undefined) {
		if (file) return void keep(destination, file);
		pickingFor.current = destination;
		input.current?.click();
	}
	return {
		notice,
		dismiss: () => setNotice(undefined),
		addToBox: (boxPos: BoxPos, file: File | undefined) => {
			const box = editable() ? followNode(editor.state, boxPos) : undefined;
			if (box) askFor({ kind: "box", box }, file);
		},
		addAsBox: (slide: FollowedNode, at: SlidePoint | undefined) => {
			if (editable()) askFor({ kind: "slide", slide, at }, undefined);
		},
		picker: (
			<input
				type="file"
				ref={input}
				accept={DECK_IMAGE_TYPES.join(",")}
				hidden
				onChange={(event) => {
					const [file] = event.target.files ?? [];
					const destination = pickingFor.current;
					if (file && destination !== undefined) void keep(destination, file);
					event.target.value = "";
				}}
			/>
		),
	};
}

/**
 * Makes `transaction` in `editor` as a change one undo takes back alone. The
 * collaboration's undo takes back together the changes made within half a
 * second of each other (Yjs's `captureTimeout`), as the keys typed in a word
 * are. An image arrives once it has uploaded, whatever the member is doing
 * then, so it would be taken back with what they typed just before it or
 * just after.
 */
function dispatchAsOwnUndoStep(editor: Editor, transaction: Transaction) {
	const undoing = yUndoPluginKey.getState(editor.state)?.undoManager;
	undoing?.stopCapturing();
	editor.view.dispatch(transaction);
	undoing?.stopCapturing();
}

/**
 * The change putting `image` where `destination` says, in `state`: `"gone"`
 * when that is gone, and `undefined` when it is there but can't take it.
 */
function imageAdding(
	state: EditorState,
	destination: ImageDestination,
	{ src, alt, naturalSize }: { src: string; alt: string; naturalSize: ImageSize | undefined },
): Transaction | "gone" | undefined {
	if (destination.kind === "box") {
		const boxPos = whereFollowedBoxIs(state.doc, destination.box);
		return boxPos === undefined ? "gone" : addImage(state, boxPos, { src, alt });
	}
	const slidePos = whereFollowedSlideIs(state.doc, destination.slide);
	if (slidePos === undefined) return "gone";
	return addImageBox(state, slidePos, destination.at, { src, alt, naturalSize });
}

/** Whether where `destination` says is still in `doc`. */
function isThere(doc: Node, destination: ImageDestination): boolean {
	const place =
		destination.kind === "box"
			? whereFollowedBoxIs(doc, destination.box)
			: whereFollowedSlideIs(doc, destination.slide);
	return place !== undefined;
}

/**
 * The image `bytes`, of `type`, once the browser has decoded it: how big it
 * is in its own pixels, `undefined` when it has no size of its own, as a
 * drawing in SVG may not. `undefined` when the browser can't decode it, as
 * when the file is damaged or cut short.
 */
async function decodedImage(
	bytes: Uint8Array,
	type: string,
): Promise<{ naturalSize: ImageSize | undefined } | undefined> {
	const address = URL.createObjectURL(new Blob([bytes as BlobPart], { type }));
	const image = new Image();
	image.src = address;
	try {
		await image.decode();
	} catch {
		return undefined;
	} finally {
		URL.revokeObjectURL(address);
	}
	const { naturalWidth: width, naturalHeight: height } = image;
	return { naturalSize: width > 0 && height > 0 ? { width, height } : undefined };
}

const POWERPOINT_FILE: ImportedFileKind = {
	name: "PowerPoint file",
	readAs: "a PowerPoint presentation",
};

/** What a PowerPoint file's import left out of the deck, as the member is told it, or `undefined` for nothing. */
function leftOutInWords({
	slidesLeftOut,
	imagesLeftOut,
	othersLeftOut,
}: PowerPointImported): string | undefined {
	const said = [
		...(slidesLeftOut > 0 ? [slidesLeftOutInWords(slidesLeftOut)] : []),
		...(imagesLeftOut > 0 ? [imagesLeftOutInWords(imagesLeftOut, POWERPOINT_FILE, "deck")] : []),
		...(othersLeftOut > 0 ? [othersLeftOutInWords(othersLeftOut)] : []),
	];
	return said.length > 0 ? said.join(" ") : undefined;
}

function slidesLeftOutInWords(count: number): string {
	const which = count === 1 ? "1 slide was" : `${count} slides were`;
	return `A deck takes the first ${MAX_IMPORTED_SLIDES} slides of a PowerPoint file, so ${which} left out.`;
}

function othersLeftOutInWords(count: number): string {
	const which =
		count === 1
			? "1 chart, video, SmartArt graphic or other thing in the PowerPoint file was"
			: `${count} charts, videos, SmartArt graphics or other things in the PowerPoint file were`;
	return `${which} left out. A deck keeps a slide's text, shapes, pictures, tables and notes, with their colours, fonts and places.`;
}

const IMAGE_REFUSED = `Choose a PNG, JPEG, GIF, WebP or static SVG image up to ${MAX_FILE_IMAGE_BYTES / (1024 * 1024)} MB.`;

const IMAGE_UNREADABLE =
	"The image wasn't added. Your browser couldn't read it, so it may be damaged.";
