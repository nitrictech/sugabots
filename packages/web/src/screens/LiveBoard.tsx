import {
	type Artboard,
	artboardNameSchema,
	type Board,
	MAX_ARTBOARD_NAME_CHARACTERS,
	STICKY_NOTE_COLORS,
} from "@sugabots/contracts/boards";
import {
	addLiveNote,
	boardFromLive,
	bringLiveArtboardToFront,
	editLiveNote,
	removeLiveArtboard,
	removeLiveNote,
	renameLiveArtboard,
	sendLiveArtboardToBack,
} from "@sugabots/contracts/live-board";
import { Schema } from "effect";
import { BringToFront, MousePointer2, Pencil, Play, SendToBack, Trash2 } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { Awareness } from "y-protocols/awareness";
import type { Doc } from "yjs";
import { DeleteDialog } from "@/ui/delete-dialog.tsx";
import { IconButton } from "@/ui/icon-button.tsx";
import { Input } from "@/ui/input.tsx";
import { NativeSelect, NativeSelectOption } from "@/ui/native-select.tsx";
import { useArtboardGesture } from "./artboard-gesture.tsx";
import { NOTE_MIN_HEIGHT } from "./BoardStickyNote.tsx";
import { type BoardPoint, BoardView } from "./BoardView.tsx";
import { Others, useAwarenessOthers } from "./live-editor.tsx";

interface Props {
	fileId?: string;
	doc: Doc;
	awareness: Awareness;
	mayChange: boolean;
	renderArtboard: (artboard: Artboard, designSystem: Board["designSystem"]) => ReactNode;
}

const inverseZoom = "scale(calc(1 / var(--board-scale, 1)))";
const outlineWidth = "calc(2px / var(--board-scale, 1))";

export function LiveBoard(props: Props) {
	return <JoinedBoard key={`${props.doc.clientID}-${props.mayChange}`} {...props} />;
}

function JoinedBoard({ fileId, doc, awareness, renderArtboard, mayChange }: Props) {
	const [board, setBoard] = useState(() => boardFromLive(doc));
	useEffect(() => {
		const read = () => {
			try {
				setBoard(boardFromLive(doc));
			} catch {
				// Keep the last valid board while concurrent changes settle.
			}
		};
		doc.on("afterTransaction", read);
		read();
		return () => doc.off("afterTransaction", read);
	}, [doc]);
	const others = useAwarenessOthers(awareness);
	const [selected, setSelected] = useState<string[]>([]);
	useEffect(() => {
		awareness.setLocalStateField("selectedArtboards", selected.slice(0, 50));
	}, [selected, awareness]);
	useEffect(() => {
		const present = new Set(board.artboards.map((a) => a.id));
		setSelected((ids) =>
			ids.every((id) => present.has(id)) ? ids : ids.filter((id) => present.has(id)),
		);
	}, [board]);
	const cursor = useRef<BoardPoint | null>(null);
	const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	function point(at: BoardPoint | null) {
		if (!at && !cursor.current) return;
		cursor.current = at;
		if (!at) {
			clearTimeout(timer.current);
			timer.current = undefined;
			awareness.setLocalStateField("boardCursor", null);
		} else if (timer.current === undefined) {
			timer.current = setTimeout(() => {
				awareness.setLocalStateField("boardCursor", cursor.current);
				timer.current = undefined;
			}, 50);
		}
	}
	useEffect(
		() => () => {
			clearTimeout(timer.current);
			timer.current = undefined;
			if (awareness.getLocalState()) {
				awareness.setLocalStateField("boardCursor", null);
				awareness.setLocalStateField("selectedArtboards", []);
			}
		},
		[awareness],
	);
	const gesture = useArtboardGesture(doc);
	const [renaming, setRenaming] = useState<string>();
	const [deleting, setDeleting] = useState<string[]>([]);
	const [noteId, setNoteId] = useState<string>();
	const [deletingNote, setDeletingNote] = useState<string>();
	const note = board.notes.find((note) => note.id === noteId);
	function selectNote(id: string) {
		setNoteId(id);
		setSelected([]);
	}
	const single = selected.length === 1 ? selected[0] : undefined;
	const preview = gesture.preview;
	const displayed = preview
		? {
				...board,
				artboards: board.artboards.map((a) =>
					a.id === preview.id ? { ...a, ...preview.change } : a,
				),
			}
		: board;
	function select(id: string, add: boolean) {
		setNoteId(undefined);
		setSelected((ids) => (add ? [...new Set([...ids, id])] : [id]));
	}
	return (
		<BoardView
			mayChange={mayChange}
			fileId={fileId}
			board={displayed}
			renderArtboard={renderArtboard}
			onEscape={() => {
				gesture.cancel();
				setNoteId(undefined);
				setSelected([]);
			}}
			onAddNote={
				mayChange
					? (center) => {
							const id = crypto.randomUUID();
							const width = 220;
							addLiveNote(doc, {
								id,
								width,
								x: Math.round(center.x - width / 2),
								y: Math.round(center.y - NOTE_MIN_HEIGHT / 2),
								text: "",
								color: "yellow",
								...(single && { artboardId: single }),
							});
							selectNote(id);
						}
					: undefined
			}
			noteControls={
				mayChange
					? (note) => ({
							selected: note.id === noteId,
							select: () => selectNote(note.id),
							change: (fields) => editLiveNote(doc, note.id, fields),
							remove: () => setDeletingNote(note.id),
						})
					: undefined
			}
			onCursor={point}
			toolbar={
				<>
					<Others others={others} />
					{mayChange && (
						<>
							<IconButton
								label="Bring to front"
								disabled={!single}
								onClick={() => single && bringLiveArtboardToFront(doc, single)}
							>
								<BringToFront />
							</IconButton>
							<IconButton
								label="Send to back"
								disabled={!single}
								onClick={() => single && sendLiveArtboardToBack(doc, single)}
							>
								<SendToBack />
							</IconButton>
							{note && (
								<NativeSelect
									aria-label="Sticky note color"
									size="sm"
									value={note.color}
									onChange={(e) => {
										const color = STICKY_NOTE_COLORS.find((value) => value === e.target.value);
										if (color) editLiveNote(doc, note.id, { color });
									}}
								>
									{STICKY_NOTE_COLORS.map((color) => (
										<NativeSelectOption key={color} value={color}>
											{color}
										</NativeSelectOption>
									))}
								</NativeSelect>
							)}
							<IconButton label="Rename" disabled={!single} onClick={() => setRenaming(single)}>
								<Pencil />
							</IconButton>
							<IconButton
								label="Delete"
								disabled={!selected.length && !note}
								onClick={() => (note ? setDeletingNote(note.id) : setDeleting(selected))}
							>
								<Trash2 />
							</IconButton>
							<DeleteDialog
								open={deleting.length > 0 || !!deletingNote}
								onOpenChange={(open) => {
									if (!open) {
										setDeleting([]);
										setDeletingNote(undefined);
									}
								}}
								title={
									deletingNote
										? "Delete sticky note?"
										: deleting.length === 1
											? "Delete artboard?"
											: `Delete ${deleting.length} artboards?`
								}
								description="This removes the selection from the board for everyone."
								pending={false}
								onDelete={() => {
									setDeletingNote(undefined);
									doc.transact(() => {
										if (deletingNote) removeLiveNote(doc, deletingNote);
										for (const id of deleting) removeLiveArtboard(doc, id);
									});
									setDeleting([]);
								}}
							/>
						</>
					)}
				</>
			}
			renderControls={(a, point, { enter, play }) => (
				<>
					<button
						type="button"
						aria-label={a.name}
						aria-pressed={selected.includes(a.id)}
						className="absolute inset-0 z-10 touch-none text-left"
						style={
							selected.includes(a.id) ? { outline: `${outlineWidth} solid var(--ring)` } : undefined
						}
						{...(mayChange && gesture.pointerHandlers(a, point))}
						onPointerDownCapture={(e) => {
							if (e.button !== 0 || !e.isPrimary) return;
							select(a.id, e.shiftKey);
						}}
						onClick={(e) => {
							if (e.detail === 0) select(a.id, e.shiftKey);
						}}
						onDoubleClick={(e) => {
							if (mayChange && e.target !== e.currentTarget) setRenaming(a.id);
							else enter();
						}}
						onKeyDown={(e) => {
							if (e.key === "Enter" && selected.includes(a.id) && fileId) {
								e.preventDefault();
								enter();
								return;
							}
							if (!mayChange || !selected.includes(a.id)) return;
							if (e.key === "Backspace" || e.key === "Delete") {
								e.preventDefault();
								setDeleting(selected);
							} else gesture.nudge(e, a);
						}}
					>
						<span
							className="absolute bottom-full left-0 origin-bottom-left truncate rounded-t bg-background px-1.5 py-1 text-xs text-muted-foreground"
							style={{ transform: inverseZoom, maxWidth: "calc(100% * var(--board-scale, 1))" }}
						>
							{a.name}
						</span>
					</button>
					{play && single === a.id && (
						<IconButton
							label={`Play ${a.name}`}
							shape="square"
							className="absolute bottom-full left-full z-30 origin-bottom-left bg-background"
							style={{ transform: inverseZoom }}
							onClick={(event) => play(event.currentTarget)}
						>
							<Play />
						</IconButton>
					)}
					{mayChange && selected.includes(a.id) && gesture.handles(a, point)}
					{mayChange && renaming === a.id && (
						<Input
							aria-label="Artboard name"
							defaultValue={a.name}
							maxLength={MAX_ARTBOARD_NAME_CHARACTERS}
							className="absolute bottom-full left-0 z-30 w-48 origin-bottom-left"
							style={{ transform: inverseZoom }}
							ref={focusName}
							onBlur={() => setRenaming(undefined)}
							onKeyDown={(e) => {
								e.stopPropagation();
								if (e.key !== "Escape" && e.key !== "Enter") return;
								e.preventDefault();
								if (e.key === "Enter") {
									const name = e.currentTarget.value.trim();
									if (!Schema.is(artboardNameSchema)(name)) {
										e.currentTarget.setCustomValidity("Enter a name without control characters.");
										e.currentTarget.reportValidity();
										return;
									}
									renameLiveArtboard(doc, a.id, name);
								}
								e.currentTarget.parentElement?.querySelector("button")?.focus();
								setRenaming(undefined);
							}}
							onChange={(e) => e.currentTarget.setCustomValidity("")}
						/>
					)}
					{others
						.filter((o) => o.selectedArtboards?.includes(a.id))
						.map(({ clientId, participant }, i) => (
							<span
								key={clientId}
								role="img"
								aria-label={`${participant.name} selected ${a.name}`}
								className="pointer-events-none absolute inset-0 z-20"
								style={{
									outline: `${outlineWidth} solid ${participant.color}`,
									outlineOffset: `calc(${(i + 1) * 2}px / var(--board-scale, 1))`,
								}}
							/>
						))}
				</>
			)}
			overlay={others.map(
				({ clientId, participant, cursor }) =>
					cursor && (
						<div
							key={clientId}
							className="pointer-events-none absolute z-30 origin-top-left"
							style={{
								left: cursor.x,
								top: cursor.y,
								transform: inverseZoom,
								color: participant.color,
							}}
						>
							<MousePointer2 size={18} fill="currentColor" />
							<span
								className="ml-3 whitespace-nowrap rounded bg-background px-1 text-xs text-foreground"
								style={{ border: `2px solid ${participant.color}` }}
							>
								{participant.name}
							</span>
						</div>
					),
			)}
		/>
	);
}

function focusName(input: HTMLInputElement | null) {
	input?.focus();
	input?.select();
}
