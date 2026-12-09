import type { Artboard, ArtboardPlace, Board } from "@sugabots/contracts/boards";
import { Maximize, Minus, Plus } from "lucide-react";
import { memo, type ReactNode, useState } from "react";
import {
	type ReactZoomPanPinchRef,
	TransformComponent,
	TransformWrapper,
	Virtualize,
} from "react-zoom-pan-pinch";
import { IconButton } from "@/ui/icon-button.tsx";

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

interface Props {
	board: Board;
	/** Drawn at the artboard's own size, inside a view-only surface. */
	renderArtboard: (artboard: Artboard) => ReactNode;
}

const ArtboardContent = memo(function ArtboardContent({
	artboard,
	renderArtboard,
}: Pick<Props, "renderArtboard"> & { artboard: Artboard }) {
	return renderArtboard(artboard);
});

/** Fills a sized container. A single transform keeps each HTML page laid out in board pixels. */
export function BoardView({ board, renderArtboard }: Props) {
	const [minScale, setMinScale] = useState(MIN_SCALE);
	const [scale, setScale] = useState(0);
	if (!board.artboards.length)
		return (
			<div className="grid h-full place-items-center text-sm text-muted-foreground">
				No artboards yet.
			</div>
		);
	function fitBoard(view: ReactZoomPanPinchRef) {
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
			panning={{ excluded: ["button"] }}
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
					<div className="flex items-center justify-end gap-1 border-b border-border bg-background px-2 py-1">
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
							onPointerDown: (event) => {
								if (!(event.target instanceof Element && event.target.closest("button")))
									event.currentTarget.focus({ preventScroll: true });
							},
						}}
						contentStyle={{ position: "relative", width: "100%", height: "100%" }}
					>
						{board.artboards.map((artboard) => (
							<div
								key={artboard.id}
								className="absolute isolate bg-artboard shadow-sm"
								style={{
									left: artboard.x,
									top: artboard.y,
									width: artboard.width,
									height: artboard.height,
								}}
							>
								<button
									type="button"
									className="absolute bottom-full left-0 origin-bottom-left truncate rounded-t bg-background px-1.5 py-1 text-left text-xs text-muted-foreground"
									style={{
										transform: "scale(calc(1 / var(--board-scale, 1)))",
										maxWidth: "calc(100% * var(--board-scale, 1))",
									}}
									aria-label={`Zoom to ${artboard.name}`}
									onDoubleClick={() => fit(view, artboard)}
									onClick={(event) => {
										if (event.detail === 0) fit(view, artboard);
									}}
								>
									{artboard.name}
								</button>
								<Virtualize
									{...artboard}
									margin={160}
									className="pointer-events-none size-full overflow-hidden"
								>
									{artboard.width * scale >= 96 && (
										<ArtboardContent artboard={artboard} renderArtboard={renderArtboard} />
									)}
								</Virtualize>
							</div>
						))}
					</TransformComponent>
				</section>
			)}
		</TransformWrapper>
	);
}
