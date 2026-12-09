import { ARTBOARD_SIDE, type Artboard } from "@sugabots/contracts/boards";
import { moveLiveArtboard } from "@sugabots/contracts/live-board";
import type { KeyboardEvent, PointerEvent } from "react";
import type { Doc } from "yjs";
import { HANDLES, type Handle } from "@/lib/box-frames.ts";
import type { PointOnBoard } from "./BoardView.tsx";
import {
	arrowShift,
	boardHandleClass,
	boardHandleStyle,
	changedFrame,
	ResizeHandle,
	useFrameGesture,
} from "./frame-controls.tsx";

const limits = {
	minWidth: ARTBOARD_SIDE.min,
	minHeight: ARTBOARD_SIDE.min,
	maxWidth: ARTBOARD_SIDE.max,
	maxHeight: ARTBOARD_SIDE.max,
};
const directions: Record<Handle, string> = {
	"top-left": "nw",
	top: "n",
	"top-right": "ne",
	right: "e",
	"bottom-right": "se",
	bottom: "s",
	"bottom-left": "sw",
	left: "w",
};

export function useArtboardGesture(doc: Doc) {
	const gesture = useFrameGesture();
	function pointerHandlers(a: Artboard, point: PointOnBoard, handle?: Handle) {
		return {
			onPointerDown: (event: PointerEvent) =>
				gesture.start(
					event,
					a.id,
					a,
					point,
					limits,
					(fields) => moveLiveArtboard(doc, a.id, fields),
					handle,
				),
		};
	}
	function nudge(event: KeyboardEvent, a: Artboard, handle?: Handle) {
		if (event.metaKey || event.ctrlKey || event.altKey) return;
		const by = arrowShift(event);
		if (!by) return;
		event.preventDefault();
		event.stopPropagation();
		const fields = changedFrame(a, handle, by, limits);
		if (Object.keys(fields).length) moveLiveArtboard(doc, a.id, fields);
	}
	function handles(a: Artboard, point: PointOnBoard) {
		return HANDLES.map((handle) => (
			<ResizeHandle
				key={handle}
				handle={handle}
				aria-label={`Resize ${a.name} (${directions[handle]})`}
				className={boardHandleClass}
				style={boardHandleStyle}
				{...pointerHandlers(a, point, handle)}
				onKeyDown={(event) => nudge(event, a, handle)}
			/>
		));
	}
	return { preview: gesture.preview, cancel: gesture.cancel, pointerHandlers, nudge, handles };
}
