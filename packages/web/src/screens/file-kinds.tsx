import type { WrittenFile, WrittenFileKind } from "@sugabots/contracts";
import { boardFromText } from "@sugabots/contracts/boards";
import { designSystemFromText } from "@sugabots/contracts/design-system";
import { cn } from "cn";
import {
	FileText,
	LayoutDashboard,
	type LucideIcon,
	Palette,
	PanelsTopLeft,
	Presentation,
} from "lucide-react";
import { type ReactNode, Suspense, useLayoutEffect, useRef, useState } from "react";
import { FILE_KIND_DOWNLOADS, FILE_KIND_LABELS } from "@/lib/file-kind-catalog.ts";
import type { PageAt } from "@/lib/files.ts";
import { lazyNamed } from "@/routes/lazy-screen.tsx";
import { Button } from "@/ui/button.tsx";
import { BoardView } from "./BoardView.tsx";
import { DesignSystemView } from "./DesignSystemView.tsx";
import { ArtboardFrame, HtmlFrame, withContentPolicy } from "./HtmlFrame.tsx";
import { DocumentMarkdown } from "./MessageMarkdown.tsx";

/**
 * How each kind of file is shown and saved. A kind added to
 * `writtenFileKindSchema` is a type error here until it says how.
 */
interface WrittenFileKindView {
	/** What it is called beside its title, such as "Document". */
	label: string;
	Icon: LucideIcon;
	/** How a download made in the browser formats the file and names its extension. */
	file?: { extension: string; type: string; formatContent: (content: string) => string };
	/** A preview of its content, version `at`, on a card among the messages; `undefined` while it loads. */
	Inline: (props: InlineProps) => ReactNode;
	/**
	 * What its card's line says of its content after who made it, such as how
	 * many slides a deck has. It may suspend while what reads the content
	 * loads, and the line says nothing more until it has.
	 */
	Detail?: (props: { content: string }) => ReactNode;
	/** Its content, version `at`, opened large. */
	Full: (props: FullProps) => ReactNode;
	/** Opened large, it reaches the stage's edges, as a canvas does, instead of sitting in its padding. */
	fillsStage?: true;
}

interface InlineProps {
	title: string;
	content: string | undefined;
	at: PageAt;
	onOpen: () => void;
}

interface FullProps {
	title: string;
	content: string;
	at: PageAt;
}

export function OutsideRunPageNote({ source }: { source: NonNullable<WrittenFile["outsideRun"]> }) {
	return (
		<span className="block text-muted-foreground text-xs">
			{source === "github"
				? "Written by a run started by a GitHub event."
				: "Written by a run started by a webhook."}
		</span>
	);
}

export function LoadOutsideRunPage({
	label,
	source,
	children,
}: {
	source: NonNullable<WrittenFile["outsideRun"]>;
	label: string;
	children: ReactNode;
}) {
	const [loaded, setLoaded] = useState(false);
	return (
		<>
			<div className="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-panel p-3">
				<OutsideRunPageNote source={source} />
				{!loaded && (
					<Button variant="secondary" size="sm" onClick={() => setLoaded(true)}>
						{label}
					</Button>
				)}
			</div>
			{loaded && children}
		</>
	);
}

/*
 * A deck is drawn by the editor's libraries, which a chat showing no deck
 * has no need of, so they load with the first deck shown.
 */
const FirstSlide = lazyNamed(
	() => import("./DeckDrawings.tsx").then(({ FirstSlide }) => ({ FirstSlide })),
	"FirstSlide",
);
const SlideCount = lazyNamed(
	() => import("./DeckDrawings.tsx").then(({ SlideCount }) => ({ SlideCount })),
	"SlideCount",
);
const DeckSlides = lazyNamed(
	() => import("./DeckDrawings.tsx").then(({ DeckSlides }) => ({ DeckSlides })),
	"DeckSlides",
);

export const FILE_KINDS: Record<WrittenFileKind, WrittenFileKindView> = {
	"design-system": {
		label: FILE_KIND_LABELS["design-system"],
		Icon: Palette,
		file: { ...FILE_KIND_DOWNLOADS["design-system"], formatContent: (content) => content },
		Inline: ({ content, title, onOpen }) =>
			content === undefined ? (
				<InlineLoading />
			) : (
				<PreviewPicture onOpen={onOpen}>
					<div className="flex h-24 overflow-hidden rounded-md">
						{Object.entries(designSystemFromText(content).tokens.colors).map(
							([name, backgroundColor]) => (
								<span key={name} className="flex-1" style={{ backgroundColor }} />
							),
						)}
					</div>
					<p className="mt-2 truncate font-medium">{title}</p>
				</PreviewPicture>
			),
		Full: DesignSystemView,
	},
	board: {
		label: FILE_KIND_LABELS.board,
		Icon: LayoutDashboard,
		Inline: () => null,
		fillsStage: true,
		Detail: ({ content }) => {
			const count = boardFromText(content).artboards.length;
			return `${count} artboard${count === 1 ? "" : "s"}`;
		},
		Full: ({ content, at }) => (
			<div className="min-h-0 flex-1">
				<BoardView
					fileId={at.fileId}
					board={boardFromText(content)}
					renderArtboard={(artboard, designSystem) => (
						<ArtboardFrame designSystem={designSystem} fileId={at.fileId} artboard={artboard} />
					)}
				/>
			</div>
		),
	},
	markdown: {
		label: FILE_KIND_LABELS.markdown,
		Icon: FileText,
		file: { ...FILE_KIND_DOWNLOADS.markdown, formatContent: (content) => content },
		Inline: DocumentPreview,
		Full: DocumentFull,
	},
	slides: {
		label: FILE_KIND_LABELS.slides,
		Icon: Presentation,
		file: { ...FILE_KIND_DOWNLOADS.slides, formatContent: (content) => content },
		Inline: DeckInline,
		Detail: SlideCount,
		Full: DeckFull,
	},
	html: {
		label: FILE_KIND_LABELS.html,
		Icon: PanelsTopLeft,
		// Opened from disk, the page still can't reach the network, as in the app's frame.
		file: { ...FILE_KIND_DOWNLOADS.html, formatContent: withContentPolicy },
		Inline: PagePreview,
		Full: ({ title, content, at }) => (
			<HtmlFrame html={content} title={title} at={at} className="min-h-0 flex-1" />
		),
	},
};

/**
 * How tall a card's preview stands, whatever it shows, so every card keeps one
 * shape. In pixels, not rems, because a page's preview fades where the
 * height the page reports, in pixels, passes it.
 */
const PREVIEW_HEIGHT_PX = 176;

/** A deck's first slide, as a card among the messages previews it (see `PreviewPicture`). */
function DeckInline({ content, at, onOpen }: InlineProps) {
	if (content === undefined) return <InlineLoading />;
	return (
		<Suspense fallback={<InlineLoading />}>
			<PreviewPicture onOpen={onOpen}>
				<FirstSlide content={content} at={at} />
			</PreviewPicture>
		</Suspense>
	);
}

/** A deck opened large to read, as at an earlier version, its slides one under another. */
function DeckFull(shown: FullProps) {
	return (
		<Suspense fallback={null}>
			<DeckSlides {...shown} />
		</Suspense>
	);
}

/** A document opened large, to read. */
function DocumentFull({ content, at }: { content: string; at: PageAt }) {
	return (
		<div className="min-h-0 flex-1 overflow-y-auto rounded-xl border border-border bg-list">
			<article className="mx-auto max-w-3xl px-6 py-6 max-md:px-4">
				<DocumentMarkdown text={content} file={at} />
			</article>
		</div>
	);
}

/** The start of a document, as a card among the messages previews it (see `PreviewPicture`). */
function DocumentPreview({ content, at, onOpen }: InlineProps) {
	if (content === undefined) return <InlineLoading />;
	return (
		<PreviewPicture onOpen={onOpen} className="text-xs">
			<DocumentMarkdown text={content} file={at} />
		</PreviewPicture>
	);
}

/**
 * What a card previews, at one height whatever its length so every card
 * keeps its shape, faded out only where it is cut off. It is a picture:
 * nothing in it can be used or focused, and screen readers skip it. Clicked
 * anywhere, it opens the file; the card's own line opens it for the keyboard
 * and names it.
 */
function PreviewPicture({
	onOpen,
	className,
	children,
}: {
	onOpen: () => void;
	className?: string;
	children: ReactNode;
}) {
	const shown = useRef<HTMLDivElement>(null);
	const [cutOff, setCutOff] = useState(false);
	useLayoutEffect(() => {
		const element = shown.current;
		if (!element) return;
		const measure = () => setCutOff(element.offsetHeight > PREVIEW_HEIGHT_PX);
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(element);
		return () => observer.disconnect();
	}, []);
	return (
		// biome-ignore lint/a11y/useKeyWithClickEvents lint/a11y/noStaticElementInteractions: a wider place for a pointer to open the file, which the card's line opens for the keyboard.
		<div
			onClick={onOpen}
			style={{ height: PREVIEW_HEIGHT_PX }}
			className={cn("w-full cursor-pointer overflow-hidden", cutOff && "mask-b-from-60%")}
		>
			{/* Inert, its links and buttons take no click: one lands on the picture, which opens the file. */}
			<div ref={shown} inert className={cn("px-4 py-3", className)}>
				{children}
			</div>
		</div>
	);
}

/**
 * A page as its card previews it: running, in a window the height of a
 * document's preview, faded out where it is cut off. It is a picture of the
 * page, so a pointer opens it large, where it can be used; the card's line
 * opens it for the keyboard.
 */
function PagePreview({
	title,
	content,
	at,
	onOpen,
}: {
	title: string;
	content: string | undefined;
	at: PageAt;
	onOpen: () => void;
}) {
	const [pageHeight, setPageHeight] = useState(0);
	if (content === undefined) return <InlineLoading />;
	return (
		// biome-ignore lint/a11y/useKeyWithClickEvents lint/a11y/noStaticElementInteractions: a wider place for a pointer to open the file, which the card's line opens for the keyboard.
		<div
			onClick={(event) => {
				// Try again, when the page couldn't be had, is the frame's own to answer.
				if (!(event.target as Element).closest("button")) onOpen();
			}}
			style={{ height: PREVIEW_HEIGHT_PX }}
			className={cn(
				"w-full cursor-pointer overflow-hidden px-4 py-3",
				pageHeight > PREVIEW_HEIGHT_PX && "mask-b-from-60%",
			)}
		>
			<HtmlFrame
				html={content}
				title={title}
				at={at}
				fitHeight
				onPageHeight={setPageHeight}
				asPicture
			/>
		</div>
	);
}

function InlineLoading() {
	return (
		<div
			style={{ height: PREVIEW_HEIGHT_PX }}
			className="grid place-content-center text-muted-foreground text-xs"
		>
			Loading…
		</div>
	);
}
