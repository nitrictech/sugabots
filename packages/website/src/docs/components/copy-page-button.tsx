import { Menu } from "@base-ui/react/menu";
import { ProviderLogo } from "@sugabots/provider-logos";
import { cn } from "cn";
import { CheckIcon, ChevronDownIcon, CopyIcon, FileTextIcon, XIcon } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { DocPage } from "@/docs/pages";
import { markdownPath } from "@/markdown";
import { fileUrl } from "@/site-meta";

/** How long the button says how copying went, before it says Copy page again. */
const COPY_FEEDBACK_MS = 1600;

/** How the last copy went, while the button still says so. */
type CopyOutcome = "copied" | "failed";

const COPY_OUTCOME_WORDS = {
	copied: { label: "Copied", announcement: "Page copied as Markdown" },
	failed: { label: "Couldn't copy", announcement: "Couldn't copy the page" },
} as const satisfies Record<CopyOutcome, { label: string; announcement: string }>;

/** Copies text to the clipboard and says how it went. Browsers leave out the clipboard on pages not served over HTTPS. */
async function copyToClipboard(text: string): Promise<CopyOutcome> {
	try {
		await navigator.clipboard.writeText(text);
		return "copied";
	} catch {
		return "failed";
	}
}

/** How big an option's icon is drawn in its square. */
const OPTION_ICON = "size-3.5";

/**
 * Each half of the split button. The halves share the border between them,
 * so the one under the pointer or focus rises above the other to show all
 * four sides of its brighter border.
 */
const splitButtonHalf =
	"relative inline-flex h-8 items-center gap-1.5 border border-landing-control text-sm font-medium text-landing-button-text transition-colors hover:z-10 hover:border-landing-control-hover hover:text-landing-text-strong focus-visible:z-10";

/** An option in the menu: its icon, and what it does said under its name. */
function Option({ icon, name, detail }: { icon: ReactNode; name: string; detail: string }) {
	return (
		<>
			<span
				aria-hidden
				className="grid size-8 shrink-0 place-items-center rounded-md border border-landing-line"
			>
				{icon}
			</span>
			<span className="flex flex-col">
				<span className="text-sm font-medium text-landing-text">{name}</span>
				<span className="text-xs text-landing-muted">{detail}</span>
			</span>
		</>
	);
}

/** Each option in the split button's menu. */
const menuOption =
	"flex cursor-pointer items-center gap-3 rounded-lg px-2 py-1.5 outline-none data-highlighted:bg-landing-chip focus-visible:ring-2 focus-visible:ring-landing-accent focus-visible:ring-inset";

/**
 * Copies the page as Markdown, for pasting into a chat with an AI assistant,
 * beside a menu with the page's Markdown address and assistants to open it in.
 */
export function CopyPageButton({
	page,
	fill = false,
	className,
}: {
	page: DocPage;
	/** Stretch across its column, with "Copy page" centred in the space the menu's chevron leaves. */
	fill?: boolean;
	className?: string;
}) {
	const [copyOutcome, setCopyOutcome] = useState<CopyOutcome>();
	// One at a time, so copying again starts the feedback's time over rather than cutting it short.
	const feedbackTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
	// Numbers each copy, so only the latest one's outcome shows, and none after the page is left.
	const latestCopy = useRef(0);
	useEffect(
		() => () => {
			latestCopy.current += 1;
			clearTimeout(feedbackTimer.current);
		},
		[],
	);
	const markdownUrl = fileUrl(markdownPath(`/docs/${page.slug}`));
	const prompt = `Read ${markdownUrl} so I can ask questions about it.`;

	async function copy() {
		latestCopy.current += 1;
		const thisCopy = latestCopy.current;
		const outcome = await copyToClipboard(page.markdown);
		if (thisCopy !== latestCopy.current) return;
		setCopyOutcome(outcome);
		clearTimeout(feedbackTimer.current);
		feedbackTimer.current = setTimeout(() => setCopyOutcome(undefined), COPY_FEEDBACK_MS);
	}
	const CopyOutcomeIcon =
		copyOutcome === "copied" ? CheckIcon : copyOutcome === "failed" ? XIcon : CopyIcon;

	const assistants = [
		{
			name: "Open in Claude",
			href: `https://claude.ai/new?${new URLSearchParams({ q: prompt })}`,
			icon: <ProviderLogo builtIn="anthropic" className={OPTION_ICON} />,
		},
		{
			name: "Open in ChatGPT",
			href: `https://chatgpt.com/?${new URLSearchParams({ q: prompt })}`,
			icon: <ProviderLogo builtIn="chatgpt" className={OPTION_ICON} />,
		},
	];

	return (
		<div className={cn("flex", className)}>
			<button
				type="button"
				onClick={copy}
				className={cn(splitButtonHalf, "rounded-l-lg px-3", fill && "flex-1 justify-center")}
			>
				<CopyOutcomeIcon aria-hidden className="size-3.5" />
				{copyOutcome ? COPY_OUTCOME_WORDS[copyOutcome].label : "Copy page"}
			</button>
			{/* Said aloud wherever the copy came from, the button or its menu, which closes as it copies. */}
			<span role="status" className="sr-only">
				{copyOutcome && COPY_OUTCOME_WORDS[copyOutcome].announcement}
			</span>
			<Menu.Root>
				<Menu.Trigger
					aria-label="More ways to read this page"
					className={cn(splitButtonHalf, "-ml-px rounded-r-lg px-2")}
				>
					<ChevronDownIcon className="size-3.5" />
				</Menu.Trigger>
				<Menu.Portal>
					<Menu.Positioner sideOffset={6} align="end" className="z-30">
						<Menu.Popup className="flex w-64 flex-col rounded-xl border border-landing-control bg-landing-raised p-1 shadow-2xl outline-none">
							<Menu.Item onClick={copy} className={menuOption}>
								<Option
									icon={<CopyIcon className={OPTION_ICON} />}
									name="Copy page"
									detail="As Markdown, for an AI assistant"
								/>
							</Menu.Item>
							<Menu.LinkItem href={markdownPath(`/docs/${page.slug}`)} className={menuOption}>
								<Option
									icon={<FileTextIcon className={OPTION_ICON} />}
									name="View as Markdown"
									detail="The page as plain text"
								/>
							</Menu.LinkItem>
							{assistants.map(({ name, href, icon }) => (
								<Menu.LinkItem
									key={name}
									href={href}
									target="_blank"
									rel="noreferrer"
									className={menuOption}
								>
									<Option icon={icon} name={name} detail="Ask questions about this page" />
								</Menu.LinkItem>
							))}
						</Menu.Popup>
					</Menu.Positioner>
				</Menu.Portal>
			</Menu.Root>
		</div>
	);
}
