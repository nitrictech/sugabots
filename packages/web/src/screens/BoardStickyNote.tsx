import {
	MAX_STICKY_NOTE_CHARACTERS,
	STICKY_NOTE_WIDTH,
	type StickyNote,
} from "@sugabots/contracts/boards";
import { type KeyboardEvent, type PointerEvent, useRef, useState } from "react";
import { Textarea } from "@/ui/textarea.tsx";
import type { PointOnBoard } from "./BoardView.tsx";
import {
	arrowShift,
	boardHandleClass,
	boardHandleStyle,
	changedFrame,
	ResizeHandle,
	useFrameGesture,
} from "./frame-controls.tsx";

const fills = { yellow: "#ffed9d", pink: "#ffcbd8", blue: "#c4e4ff", green: "#c8edc5" };
export const NOTE_MIN_HEIGHT = 100;

const limits = {
	minWidth: STICKY_NOTE_WIDTH.min,
	maxWidth: STICKY_NOTE_WIDTH.max,
	minHeight: 0,
	maxHeight: Infinity,
};

export interface NoteControls {
	selected: boolean;
	select: () => void;
	change: (fields: Partial<Omit<StickyNote, "id">>) => void;
	remove: () => void;
}

export function BoardStickyNote({
	note,
	point,
	zoomToRead,
	controls,
}: {
	note: StickyNote;
	point: PointOnBoard;
	zoomToRead: () => void;
	controls?: NoteControls;
}) {
	const [editing, setEditing] = useState(false);
	const button = useRef<HTMLButtonElement>(null);
	const gesture = useFrameGesture();
	const frame = { x: note.x, y: note.y, width: note.width, height: NOTE_MIN_HEIGHT };
	const displayed = { ...note, ...gesture.preview?.change };
	function start(event: PointerEvent, handle?: "right") {
		if (!controls || !event.isPrimary || event.button !== 0) return;
		controls.select();
		gesture.start(event, note.id, frame, point, limits, controls.change, handle);
	}
	function nudge(event: KeyboardEvent, handle?: "right") {
		if (!controls?.selected) return;
		const by = arrowShift(handle ? { key: event.key, shiftKey: false } : event);
		if (!by || (handle && !by.dx)) return;
		event.preventDefault();
		const fields = changedFrame(frame, handle, by, limits);
		if (Object.keys(fields).length) controls.change(fields);
	}
	function edit() {
		zoomToRead();
		setEditing(true);
	}
	const content = note.text || "Sticky note";
	return (
		<div
			data-sticky-note={note.id}
			onKeyDownCapture={(event) => {
				if (event.key === "Escape") gesture.cancel();
			}}
			className="absolute rounded-sm p-3 text-lg leading-snug text-sticky-note-ink shadow-md"
			style={{
				left: displayed.x,
				top: displayed.y,
				width: displayed.width,
				minHeight: NOTE_MIN_HEIGHT,
				backgroundColor: fills[note.color],
				outline: controls?.selected
					? "calc(2px / var(--board-scale, 1)) solid var(--ring)"
					: undefined,
			}}
		>
			{controls ? (
				editing && controls.selected ? (
					<Textarea
						aria-label="Sticky note text"
						className="resize-none"
						value={note.text}
						maxLength={MAX_STICKY_NOTE_CHARACTERS}
						ref={focusEditor}
						onChange={(e) => controls.change({ text: e.target.value })}
						onBlur={() => setEditing(false)}
						onKeyDown={(e) => {
							e.stopPropagation();
							if (e.key === "Escape" || (e.key === "Enter" && (e.metaKey || e.ctrlKey))) {
								e.preventDefault();
								setEditing(false);
								requestAnimationFrame(() => button.current?.focus());
							}
						}}
					/>
				) : (
					<button
						ref={button}
						type="button"
						className="block min-h-20 w-full touch-none cursor-move whitespace-pre-wrap break-words text-left"
						aria-label={content}
						aria-pressed={controls.selected}
						onPointerDown={(e) => start(e)}
						onClick={controls.select}
						onDoubleClick={edit}
						onKeyDown={(e) => {
							if (e.key === "Enter") {
								e.preventDefault();
								controls.select();
								edit();
							}
							nudge(e);
							if (controls.selected && (e.key === "Delete" || e.key === "Backspace")) {
								e.preventDefault();
								controls.remove();
							}
						}}
					>
						{content}
					</button>
				)
			) : (
				<button
					type="button"
					aria-label={`Read sticky note: ${content}`}
					className="w-full cursor-zoom-in whitespace-pre-wrap break-words text-left"
					onClick={zoomToRead}
				>
					{content}
				</button>
			)}
			{controls?.selected && (
				<ResizeHandle
					handle="right"
					aria-label="Resize sticky note"
					className={boardHandleClass}
					style={boardHandleStyle}
					onPointerDown={(event) => start(event, "right")}
					onKeyDown={(event) => nudge(event, "right")}
				/>
			)}
		</div>
	);
}
function focusEditor(node: HTMLTextAreaElement | null) {
	node?.focus();
}
