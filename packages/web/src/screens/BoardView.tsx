import type { Artboard, ArtboardPlace, Board } from "@sugabots/contracts/boards";
import { Maximize, Minus, Play, Plus } from "lucide-react";
import { memo, type ReactNode, useLayoutEffect, useRef, useState } from "react";
import {
	type ReactZoomPanPinchRef,
	TransformComponent,
	TransformWrapper,
	Virtualize,
} from "react-zoom-pan-pinch";
import { IconButton } from "@/ui/icon-button.tsx";
import { ResizeHandle } from "@/ui/resize-handle.tsx";
import { ArtboardInspector } from "./ArtboardInspector.tsx";
import { BoardPlayback } from "./BoardPlayback.tsx";

const MIN_INSPECTOR_WIDTH_PX = 224;
const MIN_SCALE = 0.02;
const MAX_SCALE = 4;
// Room in viewport pixels for the name above the topmost artboard.
const FIT_MARGIN = 32;

function boundsOf(artboards: readonly Artboard[]): ArtboardPlace {
	const x = Math.min(...artboards.map((a) => a.x));
	const y = Math.min(...artboards.map((a) => a.y));
	return {
		x,
		y,
		width: Math.max(...artboards.map((a) => a.x + a.width)) - x,
		height: Math.max(...artboards.map((a) => a.y + a.height)) - y,
	};
}

function fit(view: ReactZoomPanPinchRef, place: ArtboardPlace) {
	const viewport = view.instance.wrapperComponent;
	if (!viewport) return MIN_SCALE;
	const { clientWidth, clientHeight } = viewport;
	const scale = Math.min(
		MAX_SCALE,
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
	toolbar?: ReactNode;
	overlay?: ReactNode;
	renderControls?: (artboard: Artboard, point: PointOnBoard, actions: ArtboardActions) => ReactNode;
	onCursor?: (point: BoardPoint | null) => void;
	onEscape?: () => void;
	board: Board;
	/** Drawn at the artboard's own size, inside a view-only surface. */
	renderArtboard: (artboard: Artboard) => ReactNode;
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
	renderArtboard,
}: Pick<Props, "renderArtboard"> & { artboard: Artboard }) {
	return renderArtboard(artboard);
});

/** Fills a sized container. A single transform keeps each HTML page laid out in board pixels. */
function BoardOverview({
	fileId,
	board,
	renderArtboard,
	toolbar,
	overlay,
	renderControls,
	onCursor,
	onEscape,
	onPlay,
}: Props & { onPlay?: (artboard: Artboard, opener: HTMLButtonElement) => void }) {
	const [minScale, setMinScale] = useState(MIN_SCALE);
	const [editing, setEditing] = useState<string>();
	const pane = useRef<HTMLElement>(null);
	const [width, setWidth] = useState(304);
	const [panelOpen, setPanelOpen] = useState(false);
	const [panel, setPanel] = useState<HTMLElement | null>(null);
	const inspecting = fileId && board.artboards.some((a) => a.id === editing);
	const [scale, setScale] = useState(0);
	const first = board.artboards[0];
	if (!first && !renderControls)
		return (
			<div className="grid h-full place-items-center text-sm text-muted-foreground">
				No artboards yet.
			</div>
		);
	function fitBoard(view: ReactZoomPanPinchRef) {
		if (!board.artboards.length) return;
		const scaleToFit = fit(view, boundsOf(board.artboards));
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
			panning={{ excluded: ["button", "input"] }}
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
							{!board.artboards.length && (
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
										if (!(event.target instanceof Element && event.target.closest("button,input")))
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
												key={artboard.revision}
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
													<ArtboardContent artboard={artboard} renderArtboard={renderArtboard} />
												)}
											</Virtualize>
										)}
									</div>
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
