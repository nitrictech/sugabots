import { CheckIcon, LinkIcon } from "lucide-react";
import { useState } from "react";
import { HackerNewsIcon, LinkedInIcon, XLogoIcon } from "@/components/brand-icons";

const COPIED_FEEDBACK_MS = 1600;

const shareButton =
	"grid size-8 place-items-center rounded-lg text-landing-muted transition-colors hover:bg-landing-bubble hover:text-landing-text-strong";

/** Copying a post's address, and sharing it on X, LinkedIn and Hacker News. */
export function ShareButtons({ url, title }: { url: string; title: string }) {
	const [copied, setCopied] = useState(false);

	async function copyLink() {
		await navigator.clipboard.writeText(url);
		setCopied(true);
		setTimeout(() => setCopied(false), COPIED_FEEDBACK_MS);
	}

	const shares = [
		{
			label: "Share on X",
			href: `https://x.com/intent/post?${new URLSearchParams({ text: title, url })}`,
			Icon: XLogoIcon,
		},
		{
			label: "Share on LinkedIn",
			href: `https://www.linkedin.com/sharing/share-offsite/?${new URLSearchParams({ url })}`,
			Icon: LinkedInIcon,
		},
		{
			label: "Share on Hacker News",
			href: `https://news.ycombinator.com/submitlink?${new URLSearchParams({ u: url, t: title })}`,
			Icon: HackerNewsIcon,
		},
	];

	return (
		<div className="flex items-center gap-1">
			<button
				type="button"
				onClick={copyLink}
				aria-label={copied ? "Link copied" : "Copy link"}
				className={shareButton}
			>
				{copied ? <CheckIcon className="size-4" /> : <LinkIcon className="size-4" />}
			</button>
			{shares.map(({ label, href, Icon }) => (
				<a
					key={label}
					href={href}
					target="_blank"
					rel="noreferrer"
					aria-label={label}
					className={shareButton}
				>
					<Icon className="size-3.75" />
				</a>
			))}
		</div>
	);
}
