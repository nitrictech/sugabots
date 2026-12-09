import {
	type Artboard,
	type ArtboardPlace,
	type Board,
	MAX_STICKY_NOTES,
	type StickyNote,
} from "@sugabots/contracts/boards";
import { Maximize, Minus, Play, Plus, Redo2, Undo2 } from "lucide-react";
import { memo, type ReactNode, useContext, useLayoutEffect, useRef, useState } from "react";
import {
	type ReactZoomPanPinchRef,
	TransformComponent,
	TransformWrapper,
	Virtualize,
} from "react-zoom-pan-pinch";
import { Button } from "@/ui/button.tsx";
import { IconButton } from "@/ui/icon-button.tsx";
import { ResizeHandle } from "@/ui/resize-handle.tsx";
import { ArtboardInspector } from "./ArtboardInspector.tsx";
import { useArtboardEdits } from "./artboard-edits.ts";
import { BoardDesignSystemControl, BoardProject } from "./BoardDesignSystem.tsx";
import { BoardPlayback } from "./BoardPlayback.tsx";
import { BoardStickyNote, NOTE_MIN_HEIGHT, type NoteControls } from "./BoardStickyNote.tsx";

const MIN_INSPECTOR_WIDTH_PX = 224;
const MIN_SCALE = 0.02;
const MAX_SCALE = 4;
// Room in viewport pixels for the name above the topmost artboard.
const FIT_MARGIN = 32;

function boundsOf(artboards: readonly ArtboardPlace[]): ArtboardPlace {
	const x = Math.min(...artboards.map((a) => a.x));
	const y = Math.min(...artboards.map((a) => a.y));
	return {
		x,
		y,
		width: Math.max(...artboards.map((a) => a.x + a.width)) - x,
		height: Math.max(...artboards.map((a) => a.y + a.height)) - y,
	};
}

function fit(view: ReactZoomPanPinchRef, place: ArtboardPlace, maxScale = MAX_SCALE) {
	const viewport = view.instance.wrapperComponent;
	if (!viewport) return MIN_SCALE;
	const { clientWidth, clientHeight } = viewport;
	const scale = Math.min(
		maxScale,
		Math.max(1, clientWidth - 2 * FIT_MARGIN) / place.width,
		Math.max(1, clientHeight - 2 * FIT_MARGIN) / place.height,
	);
	void view.setTransform(
		(clientWidth - place.width * scale) / 2 - place.x * scale,
		(clientHeight - place.height * scale) / 2 - place.y * scale,
		scale,
		0,
	);
	return scale;
}

export interface BoardPoint {
	x: number;
	y: number;
}
type ClientPoint = { clientX: number; clientY: number };
export type PointOnBoard = (pointer: ClientPoint) => BoardPoint;
function pointOnBoard(view: ReactZoomPanPinchRef, pointer: ClientPoint): BoardPoint {
	const viewport = view.instance.wrapperComponent;
	const rect = viewport?.getBoundingClientRect();
	const { positionX, positionY, scale } = view.instance.state;
	return {
		x: (pointer.clientX - (rect?.left ?? 0) - positionX) / scale,
		y: (pointer.clientY - (rect?.top ?? 0) - positionY) / scale,
	};
}
interface ArtboardActions {
	enter: () => void;
	play?: (opener: HTMLButtonElement) => void;
}

interface Props {
	fileId?: string;
	mayChange?: boolean;
	toolbar?: ReactNode;
	onAddNote?: (center: BoardPoint) => void;
	noteControls?: (note: StickyNote) => NoteControls;
	overlay?: ReactNode;
	renderControls?: (artboard: Artboard, point: PointOnBoard, actions: ArtboardActions) => ReactNode;
	onCursor?: (point: BoardPoint | null) => void;
	onEscape?: () => void;
	board: Board;
	/** Drawn at the artboard's own size, inside a view-only surface. */
	renderArtboard: (artboard: Artboard, designSystem: Board["designSystem"]) => ReactNode;
}

export function BoardView({ fileId, ...props }: Props) {
	const [playingId, setPlayingId] = useState<string>();
	const returnFocus = useRef<HTMLButtonElement>(null);
	const artboards = props.board.artboards;
	const playing = artboards.find((artboard) => artboard.id === playingId);
	const open = Boolean(fileId && playing);
	useLayoutEffect(() => {
		if (!open && returnFocus.current) {
			returnFocus.current.focus();
			returnFocus.current = null;
			setPlayingId(undefined);
		}
	}, [open]);
	function play(artboard: Artboard, opener: HTMLButtonElement) {
		returnFocus.current = opener;
		setPlayingId(artboard.id);
	}
	return (
		<div className="relative isolate h-full min-h-0">
			<div className="h-full" inert={open}>
				<BoardOverview {...props} fileId={fileId} onPlay={fileId ? play : undefined} />
			</div>
			{fileId && playing && (
				<BoardPlayback
					fileId={fileId}
					artboards={artboards}
					designSystem={props.board.designSystem}
					artboard={playing}
					onOpen={setPlayingId}
					onClose={() => setPlayingId(undefined)}
				/>
			)}
		</div>
	);
}

const ArtboardContent = memo(function ArtboardContent({
	artboard,
	designSystem,
	renderArtboard,
}: Pick<Props, "renderArtboard"> & { artboard: Artboard; designSystem: Board["designSystem"] }) {
	return renderArtboard(artboard, designSystem);
});

/** Fills a sized container. A single transform keeps each HTML page laid out in board pixels. */
function BoardOverview({
	fileId,
	mayChange = false,
	board,
	renderArtboard,
	toolbar,
	onAddNote,
	noteControls,
	overlay,
	renderControls,
	onCursor,
	onEscape,
	onPlay,
}: Props & { onPlay?: (artboard: Artboard, opener: HTMLButtonElement) => void }) {
	const editsFor = useArtboardEdits(fileId);
	const [minScale, setMinScale] = useState(MIN_SCALE);
	const [editing, setEditing] = useState<string>();
	const pane = useRef<HTMLElement>(null);
	const [width, setWidth] = useState(304);
	const [panelOpen, setPanelOpen] = useState(false);
	const [panel, setPanel] = useState<HTMLElement | null>(null);
	const inspecting = fileId && board.artboards.find((a) => a.id === editing);
	const edits = inspecting && mayChange ? editsFor(inspecting) : undefined;
	const [scale, setScale] = useState(0);
	const first = board.artboards[0];
	const owner = useContext(BoardProject);
	if (!first && !board.notes.length && !renderControls && !(owner && board.designSystem))
		return (
			<div className="grid h-full place-items-center text-sm text-muted-foreground">
				No artboards yet.
			</div>
		);
	function fitBoard(view: ReactZoomPanPinchRef) {
		const places = [
			...board.artboards,
			...board.notes.map((note) => ({
				...note,
				height:
					view.instance.contentComponent?.querySelector<HTMLElement>(
						`[data-sticky-note="${note.id}"]`,
					)?.offsetHeight ?? NOTE_MIN_HEIGHT,
			})),
		];
		if (!places.length) return;
		const scaleToFit = fit(view, boundsOf(places));
		setScale(scaleToFit);
		setMinScale(Math.min(MIN_SCALE, scaleToFit));
	}
	return (
		<TransformWrapper
			minScale={minScale}
			zoomAnimation={{ disabled: true }}
			maxScale={MAX_SCALE}
			limitToBounds={false}
			wheel={{ wheelDisabled: true }}
			trackPadPanning={{ disabled: false }}
			panning={{ excluded: ["button", "input", "textarea", "select"] }}
			doubleClick={{ disabled: true }}
			onInit={fitBoard}
			onTransform={(view, state) => {
				const ground = view.instance.wrapperComponent?.style;
				ground?.setProperty("--board-scale", String(state.scale));
				ground?.setProperty("background-position", `${state.positionX}px ${state.positionY}px`);
				setScale(state.scale);
			}}
		>
			{(view) => (
				<section
					aria-label="Board"
					className="flex h-full min-h-0 flex-col"
					onKeyDown={(event) => {
						if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
						if (event.key === "Escape") {
							setEditing(undefined);
							onEscape?.();
						}
						if (!(event.ctrlKey || event.metaKey)) return;
						switch (event.key) {
							case "+":
							case "=":
								void view.zoomIn(scale * 0.25);
								break;
							case "-":
								void view.zoomOut(scale * 0.2);
								break;
							case "0":
								fitBoard(view);
								break;
							default:
								return;
						}
						event.preventDefault();
					}}
				>
					<div className="flex flex-wrap items-center justify-end gap-1 border-b border-border bg-background px-2 py-1">
						{onAddNote && (
							<Button
								size="sm"
								variant="ghost"
								disabled={board.notes.length >= MAX_STICKY_NOTES}
								onClick={() => {
									const rect = view.instance.wrapperComponent?.getBoundingClientRect();
									if (rect)
										onAddNote(
											pointOnBoard(view, {
												clientX: rect.left + rect.width / 2,
												clientY: rect.top + rect.height / 2,
											}),
										);
								}}
							>
								Add note
							</Button>
						)}
						{owner && fileId && (mayChange || board.designSystem) && (
							<BoardDesignSystemControl
								owner={owner}
								fileId={fileId}
								pin={board.designSystem}
								mayChange={mayChange}
							/>
						)}
						{edits && (
							<>
								<IconButton
									label="Undo"
									shape="square"
									disabled={edits.disabled || !edits.history.undo.length}
									onClick={() => void edits.change("undo")}
								>
									<Undo2 />
								</IconButton>
								<IconButton
									label="Redo"
									shape="square"
									disabled={edits.disabled || !edits.history.redo.length}
									onClick={() => void edits.change("redo")}
								>
									<Redo2 />
								</IconButton>
							</>
						)}
						{toolbar}
						{onPlay && first && (
							<IconButton
								label="Play prototype"
								shape="square"
								onClick={(event) => onPlay(first, event.currentTarget)}
							>
								<Play />
							</IconButton>
						)}
						<IconButton
							label="Zoom out"
							shape="square"
							disabled={scale <= minScale}
							onClick={() => void view.zoomOut(scale * 0.2)}
						>
							<Minus />
						</IconButton>
						<span className="min-w-12 text-center text-xs tabular-nums">
							{Number((scale * 100).toFixed(scale < MIN_SCALE ? 1 : 0))}%
						</span>
						<IconButton
							label="Zoom in"
							shape="square"
							disabled={scale >= MAX_SCALE}
							onClick={() => void view.zoomIn(scale * 0.25)}
						>
							<Plus />
						</IconButton>
						<IconButton label="Zoom to fit" shape="square" onClick={() => fitBoard(view)}>
							<Maximize />
						</IconButton>
					</div>
					<div className="flex min-h-0 min-w-0 flex-1">
						<div className="relative min-w-0 flex-1">
							{!board.artboards.length && !board.notes.length && (
								<p className="pointer-events-none absolute inset-0 grid place-items-center text-center text-muted-foreground">
									No artboards yet.
								</p>
							)}

							<TransformComponent
								wrapperStyle={{
									width: "100%",
									height: "100%",
									minHeight: 0,
									backgroundImage: "radial-gradient(var(--border) 1px, transparent 1px)",
									backgroundSize: "16px 16px",
								}}
								wrapperProps={{
									tabIndex: 0,
									role: "region",
									"aria-label": "Board viewport",
									onPointerLeave: () => onCursor?.(null),
									onPointerMove: (event) => {
										if (!onCursor) return;
										const rect = event.currentTarget.getBoundingClientRect();
										if (
											event.clientX < rect.left ||
											event.clientX >= rect.right ||
											event.clientY < rect.top ||
											event.clientY >= rect.bottom
										)
											onCursor(null);
										else onCursor(pointOnBoard(view, event));
									},
									onPointerDown: (event) => {
										if (!event.currentTarget.contains(event.target as Node)) return;
										if (event.target instanceof Element && !event.target.closest("[data-artboard]"))
											setEditing(undefined);
										if (
											!(
												event.target instanceof Element &&
												event.target.closest("button,input,textarea,select")
											)
										)
											event.currentTarget.focus({ preventScroll: true });
									},
								}}
								contentStyle={{ position: "relative", width: "100%", height: "100%" }}
							>
								{board.artboards.map((artboard) => (
									<div
										key={artboard.id}
										data-artboard={artboard.id}
										className="absolute isolate bg-artboard shadow-sm"
										style={{
											left: artboard.x,
											top: artboard.y,
											width: artboard.width,
											height: artboard.height,
										}}
									>
										{editing === artboard.id && fileId ? null : renderControls ? (
											renderControls(artboard, (pointer) => pointOnBoard(view, pointer), {
												enter: () => fileId && setEditing(artboard.id),
												play: onPlay && ((opener) => onPlay(artboard, opener)),
											})
										) : (
											<button
												type="button"
												className={
													fileId
														? "absolute inset-0 z-10 focus-visible:outline-ring"
														: "absolute bottom-full left-0 origin-bottom-left truncate rounded-t bg-background px-1.5 py-1 text-left text-xs text-muted-foreground"
												}
												style={{
													transform: fileId ? undefined : "scale(calc(1 / var(--board-scale, 1)))",
													maxWidth: "calc(100% * var(--board-scale, 1))",
												}}
												aria-label={fileId ? artboard.name : `Zoom to ${artboard.name}`}
												onDoubleClick={() =>
													fileId ? setEditing(artboard.id) : fit(view, artboard)
												}
												onClick={(event) => {
													if (event.detail === 0)
														fileId ? setEditing(artboard.id) : fit(view, artboard);
												}}
											>
												<span
													className={
														fileId
															? "absolute bottom-full left-0 origin-bottom-left bg-background px-1 text-xs"
															: undefined
													}
													style={
														fileId
															? { transform: "scale(calc(1 / var(--board-scale, 1)))" }
															: undefined
													}
												>
													{artboard.name}
												</span>
											</button>
										)}
										{editing === artboard.id && fileId && panel ? (
											<ArtboardInspector
												designSystem={board.designSystem}
												key={artboard.revision}
												edits={edits}
												scale={scale}
												fileId={fileId}
												artboard={artboard}
												panel={panel}
												panelOpen={panelOpen}
												setPanelOpen={setPanelOpen}
												leave={() => setEditing(undefined)}
											/>
										) : (
											<Virtualize
												{...artboard}
												margin={160}
												className="pointer-events-none size-full overflow-hidden"
											>
												{artboard.width * scale >= 96 && (
													<ArtboardContent
														designSystem={board.designSystem}
														artboard={artboard}
														renderArtboard={renderArtboard}
													/>
												)}
											</Virtualize>
										)}
									</div>
								))}
								{board.notes.map((note) => (
									<BoardStickyNote
										key={note.id}
										note={note}
										point={(pointer) => pointOnBoard(view, pointer)}
										zoomToRead={() => {
											if (view.instance.state.scale < 1)
												fit(view, { ...note, height: NOTE_MIN_HEIGHT }, 1);
										}}
										controls={noteControls?.(note)}
									/>
								))}
								{overlay}
							</TransformComponent>
						</div>
						{inspecting && (
							<aside
								ref={pane}
								hidden={!panelOpen}
								aria-label="Artboard inspector"
								style={{ width }}
								className="relative max-w-2/3 flex-none border-l sm:max-w-1/2 border-border bg-background"
							>
								<ResizeHandle
									label="Resize artboard inspector"
									pane={pane}
									edge="start"
									min={MIN_INSPECTOR_WIDTH_PX}
									onResize={setWidth}
								/>
								<div ref={setPanel} className="h-full overflow-auto p-3 text-sm" />
							</aside>
						)}
					</div>
				</section>
			)}
		</TransformWrapper>
	);
}
