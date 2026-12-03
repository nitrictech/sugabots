import type { Element } from "hast";
import { toString as hastToString } from "hast-util-to-string";
import { ImageIcon } from "lucide-react";
import { normalizeUri } from "micromark-util-sanitize-uri";
import { type ComponentProps, type MouseEvent, type ReactNode, useState } from "react";
import type { ExtraProps } from "streamdown";
import { isPlainClick } from "@/ui/back-button.tsx";
import { FileRow } from "@/ui/file-row.tsx";
import { IconTile } from "@/ui/icon-tile.tsx";
import { isInApp, LeavingDialog, type LeavingWording, LINK_WORDING } from "./leaving-the-app.tsx";

/**
 * MarkdownLink draws a link in a message's markdown as a real anchor, so
 * middle-click, Ctrl or Cmd-click and the browser's hover preview all work.
 * A plain click on a link off the app may ask first, showing the whole address;
 * see `asks`. A link back into the app opens without asking.
 */
export function MarkdownLink({
	href,
	node,
	asks,
	children,
}: ExtraProps & {
	href?: string;
	/**
	 * Which links off the app ask before opening. A bot's ask `always`, because
	 * a model's link text need not match where it goes, and a link written
	 * under a prompt injection can carry data out in its URL. A member's ask
	 * `unless-text-is-address`: one that shows where it goes opens at once.
	 */
	asks: "always" | "unless-text-is-address";
	children?: ReactNode;
}) {
	if (!href) return children;
	const addressShown = asks === "unless-text-is-address" && showsItsAddress(node, href);
	return (
		<AnchorThatAsks href={href} asks={!addressShown} wording={LINK_WORDING}>
			{children}
		</AnchorThatAsks>
	);
}

/**
 * MarkdownImageLink draws an image that wasn't loaded as a card linking to it,
 * naming it by its words and the site it is on. A plain click on one off the
 * app always asks first, as the card cuts its address short.
 */
export function MarkdownImageLink({
	href,
	children,
}: ExtraProps & {
	href?: string;
	/** The image's alt text, or else its address. */
	children?: ReactNode;
}) {
	if (!href) return children;
	return (
		<FileRow
			look="card"
			render={
				<AnchorThatAsks
					href={href}
					asks
					wording={IMAGE_WORDING}
					// `app.css` takes a message link's underline and colour off the card by this.
					data-image-link=""
				/>
			}
			className="focus-ring my-1 inline-flex max-w-full align-middle hover:border-border-strong"
			icon={
				<IconTile size="md" tone="tile">
					<ImageIcon />
				</IconTile>
			}
			title={children}
			subtitle={`Image from ${URL.parse(href, window.location.href)?.host ?? href}`}
		/>
	);
}

const IMAGE_WORDING: LeavingWording = {
	title: "Open image?",
	description: "You're about to open an image from a website outside Sugabots.",
	open: "Open image",
};

/**
 * AnchorThatAsks draws a real anchor to `href`, opening in a new tab. When
 * `asks`, a plain click on it off the app shows `wording` and the whole
 * address first; a link back into the app opens without asking.
 */
function AnchorThatAsks({
	href,
	asks,
	wording,
	children,
	...anchor
}: Omit<ComponentProps<"a">, "href" | "target" | "rel" | "onClick"> & {
	href: string;
	asks: boolean;
	wording: LeavingWording;
}) {
	const [confirming, setConfirming] = useState(false);
	function askBeforeLeaving(event: MouseEvent<HTMLAnchorElement>) {
		// A middle or modified click is the reader choosing where the link opens, so it is theirs to make unasked.
		if (!asks || isInApp(href) || !isPlainClick(event)) return;
		event.preventDefault();
		setConfirming(true);
	}
	return (
		<>
			<a {...anchor} href={href} target="_blank" rel="noreferrer" onClick={askBeforeLeaving}>
				{children}
			</a>
			<LeavingDialog href={href} wording={wording} open={confirming} onOpenChange={setConfirming} />
		</>
	);
}

/*
 * Whether a link's text is the address it goes to: written out in full, or a
 * bare `www.` or email address, which GFM links to with `http://` or `mailto:`
 * in front. The address was percent-encoded from the text by `normalizeUri`,
 * so the text is encoded the same way to compare them, or `café` never matches.
 */
function showsItsAddress(link: Element | undefined, href: string) {
	if (!link) return false;
	const text = hastToString(link);
	return [text, `http://${text}`, `mailto:${text}`].map(normalizeUri).includes(href);
}
