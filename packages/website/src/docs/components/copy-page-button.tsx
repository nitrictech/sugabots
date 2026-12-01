import { Menu } from "@base-ui/react/menu";
import { cn } from "cn";
import {
	ArrowUpRightIcon,
	CheckIcon,
	ChevronDownIcon,
	CopyIcon,
	FileTextIcon,
	type LucideIcon,
} from "lucide-react";
import { useState } from "react";
import type { DocPage } from "@/docs/pages";
import { markdownPath } from "@/markdown";
import { fileUrl } from "@/site-meta";

const COPIED_FEEDBACK_MS = 1600;

/**
 * Each half of the split button. The halves share the border between them,
 * so the one under the pointer or focus rises above the other to show all
 * four sides of its brighter border.
 */
const half =
	"relative inline-flex h-8 items-center gap-1.5 border border-landing-control text-sm font-medium text-landing-button-text transition-colors hover:z-10 hover:border-landing-control-hover hover:text-landing-text-strong focus-visible:z-10";

/** An option in the menu: what it does, said under its name. */
function Option({ Icon, name, detail }: { Icon: LucideIcon; name: string; detail: string }) {
	return (
		<>
			<span className="grid size-8 shrink-0 place-items-center rounded-md border border-landing-line">
				<Icon aria-hidden className="size-3.5" />
			</span>
			<span className="flex flex-col">
				<span className="flex items-center gap-1 text-sm font-medium text-landing-text">
					{name}
				</span>
				<span className="text-xs text-landing-muted">{detail}</span>
			</span>
		</>
	);
}

const option =
	"flex cursor-default items-center gap-3 rounded-lg px-2 py-1.5 outline-none data-highlighted:bg-landing-chip";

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
	const [copied, setCopied] = useState(false);
	const markdownUrl = fileUrl(markdownPath(`/docs/${page.slug}`));
	const prompt = `Read ${markdownUrl} so I can ask questions about it.`;

	async function copy() {
		await navigator.clipboard.writeText(page.markdown);
		setCopied(true);
		setTimeout(() => setCopied(false), COPIED_FEEDBACK_MS);
	}

	const assistants = [
		{ name: "Open in Claude", href: `https://claude.ai/new?${new URLSearchParams({ q: prompt })}` },
		{ name: "Open in ChatGPT", href: `https://chatgpt.com/?${new URLSearchParams({ q: prompt })}` },
	];

	return (
		<div className={cn("flex", className)}>
			<button
				type="button"
				onClick={copy}
				className={cn(half, "rounded-l-lg px-3", fill && "flex-1 justify-center")}
			>
				{copied ? <CheckIcon className="size-3.5" /> : <CopyIcon className="size-3.5" />}
				{copied ? "Copied" : "Copy page"}
			</button>
			<Menu.Root>
				<Menu.Trigger
					aria-label="More ways to read this page"
					className={cn(half, "-ml-px rounded-r-lg px-2")}
				>
					<ChevronDownIcon className="size-3.5" />
				</Menu.Trigger>
				<Menu.Portal>
					<Menu.Positioner sideOffset={6} align="end" className="z-30">
						<Menu.Popup className="flex w-64 flex-col rounded-xl border border-landing-control bg-landing-raised p-1 shadow-2xl outline-none">
							<Menu.Item onClick={copy} className={option}>
								<Option
									Icon={CopyIcon}
									name="Copy page"
									detail="As Markdown, for an AI assistant"
								/>
							</Menu.Item>
							<Menu.LinkItem href={markdownPath(`/docs/${page.slug}`)} className={option}>
								<Option
									Icon={FileTextIcon}
									name="View as Markdown"
									detail="The page as plain text"
								/>
							</Menu.LinkItem>
							{assistants.map(({ name, href }) => (
								<Menu.LinkItem
									key={name}
									href={href}
									target="_blank"
									rel="noreferrer"
									className={option}
								>
									<Option
										Icon={ArrowUpRightIcon}
										name={name}
										detail="Ask questions about this page"
									/>
								</Menu.LinkItem>
							))}
						</Menu.Popup>
					</Menu.Positioner>
				</Menu.Portal>
			</Menu.Root>
		</div>
	);
}
