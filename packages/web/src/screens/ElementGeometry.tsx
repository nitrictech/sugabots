import type { ArtboardPatch } from "@sugabots/contracts/artboard-patch";
import type { Frame } from "@sugabots/contracts/slide-geometry";
import { type PointerEvent, useEffect } from "react";
import { HANDLES, type Handle, type Shift } from "@/lib/box-frames.ts";
import {
	boardHandleClass,
	changedFrame,
	ResizeHandle,
	useFrameGesture,
} from "./frame-controls.tsx";

type Place = Record<"left" | "top" | "width" | "height", number>;
type Geometry = Place & {
	minWidth: number;
	maxWidth: number;
	minHeight: number;
	maxHeight: number;
};
export function elementGeometry(styles: Record<string, string | undefined>): Geometry | undefined {
	if (styles.position !== "absolute" || styles.transform !== "none") return;
	const geometry = { left: 0, top: 0, width: 0, height: 0 };
	for (const key of Object.keys(geometry) as (keyof Place)[]) {
		const value = styles[key];
		if (!value || !/^-?(?:\d+(?:\.\d+)?|\.\d+)px$/.test(value)) return;
		geometry[key] = Number.parseFloat(value);
		if (!Number.isFinite(geometry[key])) return;
	}
	const bound = (key: string, fallback: string, defaultValue: number) => {
		const value = styles[key];
		if (value === fallback) return defaultValue;
		return value && /^\d+(?:\.\d+)?px$/.test(value) ? Number.parseFloat(value) : undefined;
	};
	const minWidth = bound("min-width", "auto", 0),
		minHeight = bound("min-height", "auto", 0);
	const maxWidth = bound("max-width", "none", Infinity),
		maxHeight = bound("max-height", "none", Infinity);
	if (
		minWidth === undefined ||
		minHeight === undefined ||
		maxWidth === undefined ||
		maxHeight === undefined
	)
		return;
	return { ...geometry, minWidth, minHeight, maxWidth, maxHeight };
}
const frameOf = (geometry: Geometry): Frame => ({
	x: geometry.left,
	y: geometry.top,
	width: geometry.width,
	height: geometry.height,
});
const limitsOf = (geometry: Geometry) => ({
	minWidth: Math.max(1, geometry.minWidth),
	minHeight: Math.max(1, geometry.minHeight),
	maxWidth: Math.max(1, geometry.minWidth, geometry.maxWidth),
	maxHeight: Math.max(1, geometry.minHeight, geometry.maxHeight),
});

function styleEdits(fields: Partial<Frame>): ArtboardPatch["edits"] | undefined {
	const changes = (["width", "height", "x", "y"] as const).flatMap((key) =>
		fields[key] === undefined
			? []
			: [
					{
						op: "setStyle" as const,
						property: key === "x" ? "left" : key === "y" ? "top" : key,
						value: `${fields[key]}px`,
					},
				],
	);
	const [first, ...rest] = changes;
	return first ? [first, ...rest] : undefined;
}
export function geometryEdits(geometry: Geometry, by: Shift) {
	return styleEdits(changedFrame(frameOf(geometry), undefined, by, limitsOf(geometry)));
}
export function ElementGeometry({
	onDraggingChange,
	geometry,
	scale,
	commit,
}: {
	onDraggingChange: (active: boolean) => void;
	geometry: Geometry;
	scale: number;
	commit: (edits: ArtboardPatch["edits"]) => void;
}) {
	const gesture = useFrameGesture();
	const dragging = Boolean(gesture.preview);
	useEffect(() => {
		onDraggingChange(dragging);
		return () => onDraggingChange(false);
	}, [dragging, onDraggingChange]);
	const frame = frameOf(geometry);
	const next = { ...frame, ...gesture.preview?.change };
	const preview = {
		left: next.x - frame.x,
		top: next.y - frame.y,
		right: frame.x + frame.width - next.x - next.width,
		bottom: frame.y + frame.height - next.y - next.height,
	};
	function start(e: PointerEvent, handle?: Handle) {
		if (e.button !== 0 || !e.isPrimary) return;
		e.stopPropagation();
		gesture.start(
			e,
			"element",
			frame,
			(event) => ({ x: event.clientX / scale, y: event.clientY / scale }),
			limitsOf(geometry),
			(fields) => {
				const edits = styleEdits(fields);
				if (edits) commit(edits);
			},
			handle,
		);
	}
	return (
		<div className="absolute inset-0 outline outline-ring" style={preview}>
			{[
				"top-0 inset-x-0 h-1",
				"bottom-0 inset-x-0 h-1",
				"left-0 inset-y-0 w-1",
				"right-0 inset-y-0 w-1",
			].map((side, i) => (
				<button
					type="button"
					aria-label="Move element"
					tabIndex={i === 0 ? 0 : -1}
					key={side}
					className={`absolute pointer-events-auto touch-none cursor-move ${side}`}
					onPointerDown={(e) => start(e)}
				/>
			))}
			{HANDLES.filter((handle) => handle.includes("-")).map((handle) => (
				<ResizeHandle
					key={handle}
					handle={handle}
					tabIndex={-1}
					aria-hidden="true"
					className={boardHandleClass}
					style={{ transform: "translate(-50%, -50%)" }}
					onPointerDown={(e) => start(e, handle)}
				/>
			))}
		</div>
	);
}
