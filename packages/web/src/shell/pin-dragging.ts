import {
	draggable,
	dropTargetForElements,
	type ElementDropTargetEventBasePayload,
} from "@atlaskit/pragmatic-drag-and-drop/adapter/element-adapter";
import { combine } from "@atlaskit/pragmatic-drag-and-drop/utils/combine";
import { autoScrollForElements } from "@atlaskit/pragmatic-drag-and-drop-auto-scroll/element";
import { type CSSProperties, type RefCallback, useEffect, useEffectEvent, useState } from "react";
import { REDUCED_MOTION, useMediaQuery } from "@/lib/media.ts";
import type { ResourceOwner } from "@/lib/resource-owner.tsx";
import type { SidebarShortcuts } from "@/lib/sidebar-shortcuts.ts";

export type PinPosition = {
	dragRef?: RefCallback<HTMLAnchorElement>;
	dragged: boolean;
	preview?: CSSProperties;
	moveUp?: () => void;
	moveDown?: () => void;
};

type Placement = { from: number; to: number; stepPx: number };

/** Preview the order while dragging. The row menu makes the same moves without a drag. */
export function usePinReordering({
	pinned,
	shortcuts,
	phone,
}: {
	pinned: readonly ResourceOwner[];
	shortcuts: SidebarShortcuts;
	phone?: boolean;
}) {
	const [list, setList] = useState<HTMLUListElement | null>(null);
	const [placement, setPlacement] = useState<Placement>();
	const reducedMotion = useMediaQuery(REDUCED_MOTION);
	const canDrag = !phone && !shortcuts.saving && pinned.length > 1;

	function move(from: number, to: number) {
		const owner = pinned[from];
		if (!owner || from === to || shortcuts.saving) return;
		const order = pinned.toSpliced(from, 1);
		order.splice(to, 0, owner);
		shortcuts.movePin(order, to);
	}

	const drop = useEffectEvent(move);
	useEffect(() => {
		if (!list || !canDrag) return;
		const content = list.closest<HTMLElement>('[data-sidebar="content"]');
		const follow = (event: ElementDropTargetEventBasePayload) => {
			const next = dropAt(list, event);
			setPlacement((current) =>
				current &&
				next &&
				current.from === next.from &&
				current.to === next.to &&
				current.stepPx === next.stepPx
					? current
					: next,
			);
		};
		const clear = () => setPlacement(undefined);
		const target = dropTargetForElements({
			element: list,
			canDrop: ({ source }) => list.contains(source.element),
			onDragStart: follow,
			onDragEnter: follow,
			onDrag: follow,
			onDragLeave: clear,
			onDrop: (event) => {
				clear();
				const placement = dropAt(list, event);
				if (placement) drop(placement.from, placement.to);
			},
		});
		if (!content) return combine(target, clear);
		return combine(
			target,
			autoScrollForElements({
				element: content,
				canScroll: ({ source, input }) => {
					if (!list.contains(source.element)) return false;
					// Stop before scrolling the pins away into the other groups.
					const { top, bottom } = list.getBoundingClientRect();
					return input.clientY >= top && input.clientY <= bottom;
				},
				getAllowedAxis: () => "vertical",
			}),
			clear,
		);
	}, [list, canDrag]);

	function positionAt(index: number): PinPosition {
		const last = index === pinned.length - 1;
		const dragged = placement?.from === index;
		return {
			dragRef: canDrag ? dragPin : undefined,
			dragged,
			preview: placement && {
				translate: `0 ${offsetFor(index, placement)}px`,
				transition: dragged || reducedMotion ? undefined : "translate 150ms ease-out",
			},
			moveUp: index > 0 ? () => move(index, index - 1) : undefined,
			moveDown: last ? undefined : () => move(index, index + 1),
		};
	}

	return { listRef: setList, positionAt };
}

function dragPin(element: HTMLAnchorElement | null) {
	if (!element) return;
	return draggable({
		element,
		getInitialData: ({ input }) => ({
			grabOffsetY: input.clientY - element.getBoundingClientRect().top,
		}),
		// Keep the row under the grab point even when the browser would preview the link URL.
		onGenerateDragPreview: ({ nativeSetDragImage, location }) => {
			const { left, top } = element.getBoundingClientRect();
			const { clientX, clientY } = location.initial.input;
			nativeSetDragImage?.(element, clientX - left, clientY - top);
		},
		// Outside the list the link can still be dropped into the composer.
		getInitialDataForExternal: () => ({
			"text/uri-list": element.href,
			"text/plain": element.href,
		}),
	});
}

/** The dragged row previews the destination. Only the rows it crosses slide one place. */
function offsetFor(index: number, { from, to, stepPx }: Placement) {
	if (index === from) return (to - from) * stepPx;
	if (from < index && index <= to) return -stepPx;
	if (to <= index && index < from) return stepPx;
	return 0;
}

/** Hit-test the fixed slots, so a row sliding under the pointer can't reverse the move. */
function dropAt(
	list: HTMLUListElement,
	{ source, location }: ElementDropTargetEventBasePayload,
): Placement | undefined {
	const rows = [...list.children];
	const from = rows.findIndex((row) => row.contains(source.element));
	const row = rows[from];
	if (!row || rows.length < 2) return;
	const { top, height } = list.getBoundingClientRect();
	const rowHeight = row.getBoundingClientRect().height;
	const stepPx = (height - rowHeight) / (rows.length - 1);
	if (stepPx <= 0) return;
	const grabOffsetY = source.data.grabOffsetY;
	if (typeof grabOffsetY !== "number") return;
	const nearest = Math.round((location.current.input.clientY - grabOffsetY - top) / stepPx);
	const to = Math.max(0, Math.min(rows.length - 1, nearest));
	return { from, to, stepPx };
}
