import { isSuggestChangesEnabled } from "@handlewithcare/prosemirror-suggest-changes";
import {
	holdsSuggestion,
	SUGGESTED_DELETION,
	SUGGESTED_INSERTION,
	SUGGESTED_MODIFICATION,
	suggestionBy,
} from "@sugabots/contracts/live-document";
import { isSkipped } from "@sugabots/contracts/live-slides";
import type { SlideLayout } from "@sugabots/contracts/slide-layouts";
import type { DOMSerializer, Node } from "@tiptap/pm/model";
import { type Editor, useEditorState } from "@tiptap/react";
import { cn } from "cn";
import {
	ArrowDown,
	ArrowUp,
	EllipsisVertical,
	Eye,
	EyeOff,
	PenLine,
	Plus,
	Trash2,
} from "lucide-react";
import { type ReactNode, type Ref, useContext, useEffect, useId, useMemo, useRef } from "react";
import {
	boxesOf,
	proposedChangeOf,
	skipBlocked,
	slideActionBlocked,
	slideIndexAt,
	whereFollowedSlideIs,
} from "@/lib/deck.ts";
import { type FollowedNode, followTopLevelNodes, keyOfFollowedNode } from "@/lib/followed-node.ts";
import { SIDE_BY_SIDE, useMediaQuery } from "@/lib/media.ts";
import { SuggestionAuthor } from "@/lib/suggestion-author.ts";
import { type PendingSuggestion, pendingSuggestions } from "@/lib/suggestions.ts";
import { BotAvatar } from "@/shell/Bot.tsx";
import { Tip } from "@/ui/patterns/tip.tsx";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@/ui/primitives/dropdown-menu.tsx";
import { LayoutPicker } from "./LayoutPicker.tsx";
import { Face, type Other } from "./live-editor.tsx";
import { useSlideReordering, useThumbnailDragging } from "./slide-dragging.ts";
import { SlideDrawing } from "./slide-drawing.tsx";

/**
 * A deck's slides in order, each drawn small from the deck as it is now, with
 * the one on the stage ringed: a column beside the stage, or a row under it
 * on a phone. Each says who else is on it, whether a suggestion waits in it,
 * and whether it is skipped when presenting, and has a menu to move it, skip
 * it or present it again, or delete it. In the column a slide can also be
 * dragged to a new place; on a phone the menu is the way. A new slide is
 * added after the one on the stage.
 */
export function SlideStrip({
	editor,
	current,
	others,
	serializer,
	editable,
	onSelect,
	onAdd,
	onMove,
	onSkip,
	onRemove,
}: {
	editor: Editor;
	/** The index of the slide on the stage. */
	current: number;
	others: readonly Other[];
	serializer: DOMSerializer;
	/** Whether the deck can be changed here, which it can't once its editor has stopped. */
	editable: boolean;
	onSelect: (index: number) => void;
	onAdd: (layout: SlideLayout) => void;
	/** Moves the slide at `from` to stand at `to`. */
	onMove: (from: number, to: number) => void;
	/** Skips the slide at `index` when presenting, or presents it again. */
	onSkip: (index: number, skipped: boolean) => void;
	onRemove: (index: number) => void;
}) {
	const state = useEditorState({
		editor,
		selector: ({ editor: current }) => current.state,
		equalityFn: (before, after) =>
			before.doc === after?.doc &&
			isSuggestChangesEnabled(before) === isSuggestChangesEnabled(after),
	});
	const slides = state.doc.children;
	const followedSlides = useMemo(() => followTopLevelNodes(state), [state]);
	const shown = useRef<HTMLLIElement>(null);
	// biome-ignore lint/correctness/useExhaustiveDependencies: the slide on the stage is brought into view whenever it changes.
	useEffect(() => {
		shown.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
	}, [current]);
	const strip = useRef<HTMLElement>(null);
	const list = useRef<HTMLOListElement>(null);
	// Tailwind's `md`, from which the `max-md:` classes below leave the strip a column.
	const column = useMediaQuery(SIDE_BY_SIDE);
	const canReorder = editable && slides.length > 1;
	const draggable = canReorder && column;
	const { dragged, dropGap } = useSlideReordering({
		strip,
		list,
		slides,
		enabled: draggable,
		onMove: (from, to) => {
			// A remote edit can reach the editor before the strip redraws its drop targets.
			if (state.doc === editor.state.doc) onMove(from, to);
		},
	});
	function actOnSlide(slide: FollowedNode, action: (index: number) => void) {
		const { doc } = editor.state;
		const pos = whereFollowedSlideIs(doc, slide);
		if (pos !== undefined) action(slideIndexAt(doc, pos));
	}
	return (
		<nav
			ref={strip}
			aria-label="Slides"
			className="flex w-48 shrink-0 flex-col gap-2.5 overflow-y-auto pt-4 pr-3 pb-6 pl-4 max-md:w-auto max-md:flex-row max-md:items-center max-md:overflow-x-auto max-md:overflow-y-hidden max-md:border-border max-md:border-t max-md:bg-background max-md:px-4 max-md:pt-3 max-md:pb-5"
		>
			{editable && (
				<LayoutPicker
					heading="New slide"
					onPick={onAdd}
					className="focus-ring ml-6 flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-sm border border-border bg-secondary px-2.5 font-medium text-foreground text-xs transition-colors hover:bg-foreground/10 data-popup-open:bg-foreground/10 max-md:hidden"
				>
					<Plus aria-hidden size={14} />
					New slide
				</LayoutPicker>
			)}
			<ol ref={list} className="m-0 flex list-none flex-col gap-2.5 p-0 max-md:flex-row">
				{slides.map((node, index) => {
					const followed = followedSlides[index];
					const moveBlocked = canReorder ? slideActionBlocked(state, node, "move") : undefined;
					const menu = editable && followed && (
						<SlideMenu
							number={index + 1}
							first={index === 0}
							last={index === slides.length - 1}
							moveBlocked={moveBlocked}
							skipped={isSkipped(node)}
							skipBlocked={skipBlocked(node)}
							deleteBlocked={slideActionBlocked(state, node, "delete")}
							onMove={(by) => actOnSlide(followed, (from) => onMove(from, from + by))}
							onSkip={(skipped) => actOnSlide(followed, (index) => onSkip(index, skipped))}
							onRemove={() => actOnSlide(followed, onRemove)}
						/>
					);
					return (
						<Thumbnail
							key={followed ? keyOfFollowedNode(followed) : `untracked-${index}`}
							ref={index === current ? shown : undefined}
							slide={node}
							index={index}
							current={index === current}
							others={others.filter((other) => other.slide === index)}
							serializer={serializer}
							draggable={draggable && !!followed && !moveBlocked}
							dragged={node === dragged}
							dropLine={dropLineOn(index, slides.length, dropGap)}
							onSelect={onSelect}
							menu={menu}
						/>
					);
				})}
			</ol>
			{editable && (
				<LayoutPicker
					heading="New slide"
					label="New slide"
					onPick={onAdd}
					className="focus-ring grid size-16 shrink-0 place-items-center rounded-md border border-border bg-secondary text-foreground transition-colors hover:bg-foreground/10 data-popup-open:bg-foreground/10 md:hidden"
				>
					<Plus aria-hidden size={18} />
				</LayoutPicker>
			)}
		</nav>
	);
}

/**
 * Which edge of the thumbnail at `index`, of `count`, the drop line goes on
 * for the gap `gap` (see `useSlideReordering`): above it, or below the last.
 */
function dropLineOn(
	index: number,
	count: number,
	gap: number | undefined,
): "above" | "below" | undefined {
	if (gap === index) return "above";
	return gap === count && index === count - 1 ? "below" : undefined;
}

/** One slide in the strip. */
function Thumbnail({
	ref,
	slide,
	index,
	current,
	others,
	serializer,
	draggable,
	dragged,
	dropLine,
	onSelect,
	menu,
}: {
	ref?: Ref<HTMLLIElement>;
	slide: Node;
	index: number;
	current: boolean;
	others: readonly Other[];
	serializer: DOMSerializer;
	/** Whether it can be dragged to a new place. */
	draggable: boolean;
	/** Whether it is being dragged, and so drawn faint where it is. */
	dragged: boolean;
	/** Where a line marks the place a dragged slide would land. */
	dropLine: "above" | "below" | undefined;
	onSelect: (index: number) => void;
	menu: ReactNode;
}) {
	const proposed = proposedChangeOf(slide);
	const skipped = isSkipped(slide);
	const suggestion = useMemo(() => firstSuggestionOn(slide), [slide]);
	const authorOf = useContext(SuggestionAuthor);
	const author = suggestion ? authorOf(suggestion.by) : undefined;
	const frame = useRef<HTMLDivElement>(null);
	const cover = useRef<HTMLDivElement>(null);
	useThumbnailDragging({ frame, cover, slide, enabled: draggable });
	const number = index + 1;
	return (
		<li
			ref={ref}
			className={cn("relative flex gap-2 max-md:w-28 max-md:flex-none", dragged && "opacity-40")}
		>
			{dropLine && (
				<span
					aria-hidden
					className={cn(
						"pointer-events-none absolute right-0 left-6 h-0.5 rounded-full bg-slide-accent",
						dropLine === "above" ? "-top-1.5" : "-bottom-1.5",
					)}
				/>
			)}
			<span
				aria-hidden
				className={cn(
					"w-4 shrink-0 pt-0.5 text-right text-xs tabular-nums max-md:hidden",
					current ? "text-foreground" : "text-muted-foreground",
				)}
			>
				{number}
			</span>
			<div
				ref={frame}
				className={cn(
					"group relative min-w-0 flex-1 rounded-md",
					current ? "ring-2 ring-slide-accent" : "ring-1 ring-border",
					proposed === "adding" &&
						"outline-2 outline-blue-700 dark:outline-blue-400 outline-offset-2 outline-dashed",
					proposed === "removing" && "opacity-50",
				)}
			>
				<SlideDrawing
					slide={slide}
					serializer={serializer}
					inert
					className={cn("rounded-md", skipped && "opacity-40")}
				/>
				{/* Below the menu's ⋮, which has the top-left corner. */}
				{skipped && (
					<span
						aria-hidden
						className="pointer-events-none absolute bottom-1 left-1 grid size-4 place-items-center rounded-full bg-popover text-foreground ring-1 ring-border"
					>
						<EyeOff size={10} />
					</span>
				)}
				{/* biome-ignore lint/a11y/useSemanticElements: Firefox starts a drag on a <button> only from its text, and this one, with none, covers the whole thumbnail. */}
				<div
					ref={cover}
					role="button"
					tabIndex={0}
					aria-label={`Slide ${number}${PROPOSED_WORDS[proposed ?? "none"]}${skipped ? SKIPPED_WORDS : ""}: ${titleOf(slide)}`}
					aria-current={current ? "true" : undefined}
					onClick={() => onSelect(index)}
					onKeyDown={(event) => {
						if (event.key !== "Enter" && event.key !== " ") return;
						// Space would also scroll the strip.
						event.preventDefault();
						onSelect(index);
					}}
					className="focus-ring absolute inset-0 cursor-pointer rounded-md"
				/>
				{(others.length > 0 || suggestion) && (
					<div className="pointer-events-none absolute top-1 right-1 left-7 -m-px flex items-center justify-end gap-1 overflow-hidden p-px">
						{others.map(({ clientId, participant }) => (
							<Tip key={clientId} label={`${participant.name} is on this slide`}>
								<Face
									participant={participant}
									size={THUMBNAIL_FACE_PX}
									aria-label={`${participant.name} is on this slide`}
									className="pointer-events-auto"
								/>
							</Tip>
						))}
						{author && (
							<span
								role="img"
								aria-label={`${author.name} has a suggestion on this slide`}
								className="grid size-4 place-items-center rounded-full bg-popover text-blue-700 dark:text-blue-400 ring-1 ring-blue-700/40 dark:ring-blue-400/40"
							>
								{author.avatar ? (
									<BotAvatar {...author.avatar} size={12} />
								) : (
									<PenLine aria-hidden size={10} />
								)}
							</span>
						)}
					</div>
				)}
				{menu}
			</div>
		</li>
	);
}

/** The first suggestion waiting on a slide or in one of its boxes. */
function firstSuggestionOn(slide: Node): Pick<PendingSuggestion, "by"> | undefined {
	if (!holdsSuggestion(slide)) return undefined;
	const own = slide.marks.find(
		(mark) => mark.attrs.id !== undefined && mark.type.name in SUGGESTION_NAMES,
	);
	return own ? { by: suggestionBy(own.attrs.id) } : pendingSuggestions(slide)[0];
}

const SUGGESTION_NAMES = {
	[SUGGESTED_INSERTION]: true,
	[SUGGESTED_DELETION]: true,
	[SUGGESTED_MODIFICATION]: true,
};

const PROPOSED_WORDS = { adding: ", proposed", removing: ", proposed for removal", none: "" };

const SKIPPED_WORDS = ", skipped when presenting";

const THUMBNAIL_FACE_PX = 14;

/**
 * What a slide is called in the strip: the first words of its title's box,
 * else of any box, as on a slide from a file whose title is no placeholder,
 * or "Untitled" while it has none. A slide's boxes are held in the order they
 * are drawn, which on a slide from a file may put a footer or a master's
 * graphic first.
 */
function titleOf(slide: Node): string {
	const boxes = boxesOf(slide);
	const titles = boxes.filter(({ attributes }) => attributes.role === "title");
	for (const { node } of [...titles, ...boxes]) {
		const words = firstWordsIn(node);
		if (words) return words;
	}
	return "Untitled";
}

/** The words of the first line of `node` that has any. */
function firstWordsIn(node: Node): string {
	let words = "";
	node.descendants((child) => {
		if (words === "" && child.isTextblock) words = child.textContent.trim();
		return words === "";
	});
	return words;
}

/** Moving a slide in the deck, skipping it when presenting, or deleting it, from a menu on its thumbnail. */
function SlideMenu({
	number,
	first,
	last,
	moveBlocked,
	skipped,
	skipBlocked,
	deleteBlocked,
	onMove,
	onSkip,
	onRemove,
}: {
	number: number;
	first: boolean;
	last: boolean;
	moveBlocked: string | undefined;
	skipped: boolean;
	skipBlocked: string | undefined;
	deleteBlocked: string | undefined;
	onMove: (by: -1 | 1) => void;
	onSkip: (skipped: boolean) => void;
	onRemove: () => void;
}) {
	const hint = useId();
	const reasons = [...new Set([moveBlocked, skipBlocked, deleteBlocked])].filter(Boolean).join(" ");
	return (
		<DropdownMenu>
			<DropdownMenuTrigger
				aria-label={`More for slide ${number}`}
				className="focus-ring absolute top-1 left-1 grid size-5 place-items-center rounded-sm bg-popover text-foreground opacity-0 ring-1 ring-border transition-opacity hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100 data-popup-open:opacity-100 max-md:opacity-100"
			>
				<EllipsisVertical aria-hidden size={12} />
			</DropdownMenuTrigger>
			<DropdownMenuContent aria-describedby={reasons ? hint : undefined} className="w-auto">
				<DropdownMenuItem disabled={first || !!moveBlocked} onClick={() => onMove(-1)}>
					<ArrowUp aria-hidden />
					Move up
				</DropdownMenuItem>
				<DropdownMenuItem disabled={last || !!moveBlocked} onClick={() => onMove(1)}>
					<ArrowDown aria-hidden />
					Move down
				</DropdownMenuItem>
				<DropdownMenuItem disabled={!!skipBlocked} onClick={() => onSkip(!skipped)}>
					{skipped ? <Eye aria-hidden /> : <EyeOff aria-hidden />}
					{skipped ? "Unskip slide" : "Skip slide"}
				</DropdownMenuItem>
				<DropdownMenuItem variant="destructive" disabled={!!deleteBlocked} onClick={onRemove}>
					<Trash2 aria-hidden />
					Delete slide
				</DropdownMenuItem>
				{reasons && (
					<p id={hint} className="max-w-56 px-2.5 py-1.5 text-muted-foreground text-xs">
						{reasons}
					</p>
				)}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
