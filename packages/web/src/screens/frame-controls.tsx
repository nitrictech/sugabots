import type { Frame } from "@sugabots/contracts/slide-geometry";
import type { ComponentProps, CSSProperties, PointerEvent as ReactPointerEvent } from "react";
import { useLayoutEffect, useRef, useState } from "react";
import {
	type FrameLimits,
	type Handle,
	movedFrame,
	movesEdge,
	NO_SNAP_LINES,
	resizedFrame,
	type Shift,
} from "@/lib/box-frames.ts";

/** How far an arrow key moves a box, or a side of one, and with Shift held. */
const NUDGE_SLIDE_PX = 1;
const NUDGE_WITH_SHIFT_SLIDE_PX = 10;

/** A way an arrow key moves a box: back, not at all, or on, by a step across, and by a step down. */
interface Direction {
	across: -1 | 0 | 1;
	down: -1 | 0 | 1;
}

/** Which way each arrow key moves a box. */
const ARROWS: Partial<Record<string, Direction>> = {
	ArrowLeft: { across: -1, down: 0 },
	ArrowRight: { across: 1, down: 0 },
	ArrowUp: { across: 0, down: -1 },
	ArrowDown: { across: 0, down: 1 },
};

/**
 * Where `handle` sits on its box's outline, as parts of the box's width and
 * height, by the edges it moves, and the pointer over it: along a side, the
 * pointer points across the side, and at a corner, along the diagonal through
 * the corner.
 */
function handleStyle(handle: Handle): CSSProperties {
	const across = movesEdge(handle, "left") ? 0 : movesEdge(handle, "right") ? 1 : 0.5;
	const down = movesEdge(handle, "top") ? 0 : movesEdge(handle, "bottom") ? 1 : 0.5;
	const cursor =
		across === 0.5
			? "ns-resize"
			: down === 0.5
				? "ew-resize"
				: across === down
					? "nwse-resize"
					: "nesw-resize";
	return { left: percent(across), top: percent(down), cursor };
}

const percent = (fraction: number) => `${fraction * 100}%`;

export function arrowShift(event: { key: string; shiftKey: boolean }): Shift | undefined {
	const direction = ARROWS[event.key];
	if (!direction) return;
	const step = event.shiftKey ? NUDGE_WITH_SHIFT_SLIDE_PX : NUDGE_SLIDE_PX;
	return { dx: direction.across * step, dy: direction.down * step };
}

export function ResizeHandle({
	handle,
	style,
	...props
}: ComponentProps<"button"> & { handle: Handle }) {
	return (
		<button type="button" style={{ ...handleStyle(handle), ...style }} {...props}>
			<span aria-hidden />
		</button>
	);
}

export function trackPointer(
	control: Element,
	pointerId: number,
	actions: {
		move: (event: PointerEvent) => void;
		release: (event: PointerEvent) => void;
		cancel: () => void;
	},
) {
	const matching = (action: (event: PointerEvent) => void) => (event: PointerEvent) => {
		if (event.pointerId === pointerId) action(event);
	};
	const move = matching(actions.move),
		release = matching(actions.release),
		cancel = matching(actions.cancel);
	control.setPointerCapture(pointerId);
	window.addEventListener("pointermove", move);
	window.addEventListener("pointerup", release);
	window.addEventListener("pointercancel", cancel);
	return () => {
		window.removeEventListener("pointermove", move);
		window.removeEventListener("pointerup", release);
		window.removeEventListener("pointercancel", cancel);
		if (control.hasPointerCapture(pointerId)) control.releasePointerCapture(pointerId);
	};
}

export function changedFrame(
	start: Frame,
	handle: Handle | undefined,
	by: Shift,
	limits: FrameLimits,
) {
	const { frame } = handle
		? resizedFrame(start, handle, by, NO_SNAP_LINES, limits)
		: movedFrame(start, by, NO_SNAP_LINES, limits);
	const fields: Partial<Record<keyof Frame, number>> = {};
	for (const key of ["x", "y", "width", "height"] as const) {
		if (frame[key] !== start[key]) fields[key] = frame[key];
	}
	return fields;
}

export const boardHandleClass =
	"absolute z-20 size-3 pointer-events-auto touch-none rounded-sm border border-ring bg-background focus-visible:ring-2";
export const boardHandleStyle = {
	transform: "translate(-50%, -50%) scale(calc(1 / var(--board-scale, 1)))",
};

export function useFrameGesture() {
	const tracking = useRef<() => void>(undefined);
	const [preview, setPreview] = useState<{ id: string; change: Partial<Frame> }>();
	useLayoutEffect(() => () => tracking.current?.(), []);
	function cancel() {
		tracking.current?.();
		tracking.current = undefined;
		setPreview(undefined);
	}
	function start(
		event: ReactPointerEvent,
		id: string,
		frame: Frame,
		point: (event: { clientX: number; clientY: number }) => { x: number; y: number },
		limits: FrameLimits,
		commit: (fields: Partial<Frame>) => void,
		handle?: Handle,
	) {
		if (
			!event.isPrimary ||
			event.button !== 0 ||
			tracking.current ||
			!(event.target instanceof Element)
		)
			return;
		const from = point(event);
		const control = event.target;
		const change = (event: PointerEvent) => {
			const at = point(event);
			return changedFrame(frame, handle, { dx: at.x - from.x, dy: at.y - from.y }, limits);
		};
		const lost = (e: Event) => {
			if ((e as PointerEvent).pointerId === event.pointerId) cancel();
		};
		control.addEventListener("lostpointercapture", lost);
		const stop = trackPointer(control, event.pointerId, {
			move(e) {
				setPreview({ id, change: change(e) });
			},
			release(e) {
				const fields = change(e);
				cancel();
				if (Object.keys(fields).length) commit(fields);
			},
			cancel,
		});
		tracking.current = () => {
			control.removeEventListener("lostpointercapture", lost);
			stop();
		};
	}
	return { start, cancel, preview };
}
