import type { WrittenFile, WrittenFileKind } from "@sugabots/contracts";
import { cn } from "cn";
import { FileText, type LucideIcon, PanelsTopLeft, Presentation } from "lucide-react";
import { type ReactNode, Suspense, useLayoutEffect, useRef, useState } from "react";
import { FILE_KIND_DOWNLOADS, FILE_KIND_LABELS } from "@/lib/file-kind-catalog.ts";
import type { PageAt } from "@/lib/files.ts";
import { lazyNamed } from "@/routes/lazy-screen.tsx";
import { Button } from "@/ui/button.tsx";
import { HtmlFrame, withContentPolicy } from "./HtmlFrame.tsx";
import { DocumentMarkdown } from "./MessageMarkdown.tsx";

/**
 * How each kind of file is shown and saved. A kind added to
 * `writtenFileKindSchema` is a type error here until it says how.
 */
interface WrittenFileKindView {
	/** What it is called beside its title, such as "Document". */
	label: string;
	Icon: LucideIcon;
	/** How Download saves it: as `type`, ending in `.extension`, holding `formatContent` its content. */
	file: { extension: string; type: string; formatContent: (content: string) => string };
	/** A preview of its content, version `at`, on a card among the messages; `undefined` while it loads. */
	Inline: (props: InlineProps) => ReactNode;
	/** Its content, version `at`, opened large. */
	Full: (props: FullProps) => ReactNode;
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
	source,
	children,
}: {
	source: NonNullable<WrittenFile["outsideRun"]>;
	children: ReactNode;
}) {
	const [loaded, setLoaded] = useState(false);
	return (
		<>
			<div className="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-panel p-3">
				<OutsideRunPageNote source={source} />
				{!loaded && (
					<Button variant="secondary" size="sm" onClick={() => setLoaded(true)}>
						Load page
					</Button>
				)}
			</div>
			{loaded && children}
		</>
	);
}

export const FILE_KINDS: Record<WrittenFileKind, WrittenFileKindView> = {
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
		Full: DeckFull,
	},
	html: {
		label: FILE_KIND_LABELS.html,
		Icon: PanelsTopLeft,
		// Opened from disk, the page still can't reach the network, as in the app's frame.
		file: { ...FILE_KIND_DOWNLOADS.html, formatContent: withContentPolicy },
		Inline: PagePreview,
		Full: ({ title, content, at }) => (
			<div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-border">
				<HtmlFrame html={content} title={title} at={at} className="min-h-0 flex-1" />
			</div>
		),
	},
};

/**
 * How tall a card's preview stands, whatever it shows, so every card keeps one
 * shape. In pixels, not rems, because a page's preview fades where the
 * height the page reports, in pixels, passes it.
 */
const PREVIEW_HEIGHT_PX = 176;

/*
 * A deck is drawn by the editor's libraries, which a chat showing no deck
 * has no need of, so they load with the first deck shown.
 */
const DeckPreview = lazyNamed(
	() => import("./DeckDrawings.tsx").then(({ DeckPreview }) => ({ DeckPreview })),
	"DeckPreview",
);
const DeckSlides = lazyNamed(
	() => import("./DeckDrawings.tsx").then(({ DeckSlides }) => ({ DeckSlides })),
	"DeckSlides",
);

/** A deck's first slide in a card among the messages, opening the deck when clicked. */
function DeckInline({ content, ...shown }: InlineProps) {
	if (content === undefined) return <InlineLoading />;
	return (
		<Suspense fallback={<InlineLoading />}>
			<DeckPreview {...shown} content={content} />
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

/**
 * The start of a document, at one height whatever its length so every card
 * keeps its shape, faded out only where it is cut off. It is a picture of the
 * document: nothing in it can be used or focused, and screen readers skip it.
 * Clicked anywhere, it opens in full; the card's own line opens it for the
 * keyboard and names it.
 */
function DocumentPreview({
	content,
	at,
	onOpen,
}: {
	title: string;
	content: string | undefined;
	at: PageAt;
	onOpen: () => void;
}) {
	if (content === undefined) return <InlineLoading />;
	return <DocumentStart content={content} at={at} onOpen={onOpen} />;
}

function DocumentStart({
	content,
	at,
	onOpen,
}: {
	content: string;
	at: PageAt;
	onOpen: () => void;
}) {
	const words = useRef<HTMLDivElement>(null);
	const [cutOff, setCutOff] = useState(false);
	useLayoutEffect(() => {
		const written = words.current;
		if (!written) return;
		const measure = () => setCutOff(written.offsetHeight > PREVIEW_HEIGHT_PX);
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(written);
		return () => observer.disconnect();
	}, []);
	return (
		// biome-ignore lint/a11y/useKeyWithClickEvents lint/a11y/noStaticElementInteractions: a wider place for a pointer to open the file, which the card's line opens for the keyboard.
		<div
			onClick={onOpen}
			style={{ height: PREVIEW_HEIGHT_PX }}
			className={cn("w-full cursor-pointer overflow-hidden text-xs", cutOff && "mask-b-from-60%")}
		>
			{/* Inert, its links and buttons take no click: one lands on the preview, which opens the file. */}
			<div ref={words} inert className="px-4 py-3">
				<DocumentMarkdown text={content} file={at} />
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
				"w-full cursor-pointer overflow-hidden",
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
