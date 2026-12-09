import {
	ARTBOARD_ESCAPE_MESSAGE,
	ARTBOARD_OPEN_MESSAGE,
	type Artboard,
	type BoardDesignSystem,
} from "@sugabots/contracts/boards";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { IconButton } from "@/ui/icon-button.tsx";
import { ArtboardFrame } from "./HtmlFrame.tsx";

export function BoardPlayback({
	fileId,
	designSystem,
	artboards,
	artboard,
	onOpen,
	onClose,
}: {
	fileId: string;
	designSystem?: BoardDesignSystem | undefined;
	artboards: readonly Artboard[];
	artboard: Artboard;
	onOpen: (id: string) => void;
	onClose: () => void;
}) {
	const frame = useRef<HTMLIFrameElement>(null);
	const viewport = useRef<HTMLDivElement>(null);
	const close = useRef<HTMLButtonElement>(null);
	const [missing, setMissing] = useState<{ from: string; target: string }>();
	const [size, setSize] = useState({ width: 0, height: 0 });
	useLayoutEffect(() => {
		const element = viewport.current;
		if (!element) return;
		const measure = () => setSize({ width: element.clientWidth, height: element.clientHeight });
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(element);
		return () => observer.disconnect();
	}, []);
	useLayoutEffect(() => close.current?.focus(), []);
	useEffect(() => {
		function receive(event: MessageEvent) {
			const source = frame.current?.contentWindow;
			if (!source || event.source !== source) return;
			const { data } = event;
			if (!data || typeof data !== "object") return;
			if (data.type === ARTBOARD_ESCAPE_MESSAGE) onClose();
			if (data.type !== ARTBOARD_OPEN_MESSAGE || typeof data.name !== "string") return;
			const target =
				artboards.find((candidate) => candidate.id === data.name) ??
				artboards.find((candidate) => candidate.name === data.name);
			if (target) {
				setMissing(undefined);
				close.current?.focus();
				onOpen(target.id);
			} else setMissing({ from: artboard.id, target: data.name.slice(0, 256) });
		}
		function closeOnEscape(event: KeyboardEvent) {
			if (event.key !== "Escape") return;
			event.stopPropagation();
			onClose();
		}
		window.addEventListener("message", receive);
		window.addEventListener("keydown", closeOnEscape, true);
		return () => {
			window.removeEventListener("message", receive);
			window.removeEventListener("keydown", closeOnEscape, true);
		};
	}, [artboard.id, artboards, onOpen, onClose]);
	const index = artboards.indexOf(artboard);
	const previous = artboards[index - 1];
	const next = artboards[index + 1];
	const { width, height } = artboard;
	const scale = Math.min(1, size.width / width, size.height / height);
	return (
		<div
			role="dialog"
			aria-label="Prototype playback"
			className="absolute inset-0 z-10 flex flex-col bg-muted"
		>
			<div className="flex items-center gap-1 border-b border-border bg-background px-2 py-1">
				<h2 className="min-w-0 flex-1 truncate pl-1 font-medium text-sm">{artboard.name}</h2>
				<IconButton
					label="Previous artboard"
					shape="square"
					disabled={!previous}
					onClick={() => {
						setMissing(undefined);
						if (previous) onOpen(previous.id);
					}}
				>
					<ChevronLeft />
				</IconButton>
				<IconButton
					label="Next artboard"
					shape="square"
					disabled={!next}
					onClick={() => {
						setMissing(undefined);
						if (next) onOpen(next.id);
					}}
				>
					<ChevronRight />
				</IconButton>
				<IconButton ref={close} label="Close prototype" shape="square" onClick={onClose}>
					<X />
				</IconButton>
			</div>
			{missing?.from === artboard.id && (
				<p role="status">This links to “{missing.target}”, which isn't on this board.</p>
			)}
			<div className="relative min-h-0 flex-1 overflow-hidden" ref={viewport}>
				<div
					className="absolute top-1/2 left-1/2 bg-artboard shadow-sm"
					style={{ width, height, transform: `translate(-50%, -50%) scale(${scale})` }}
				>
					<ArtboardFrame
						designSystem={designSystem}
						key={`${artboard.id}:${artboard.revision}`}
						fileId={fileId}
						artboard={artboard}
						asPicture={false}
						ref={frame}
					/>
				</div>
			</div>
		</div>
	);
}
