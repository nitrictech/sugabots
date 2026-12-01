import { linkMayGoTo } from "@sugabots/contracts/live-document";
import { type MouseEvent, useState } from "react";
import { isInApp, LeavingDialog, LINK_WORDING } from "./leaving-the-app.tsx";

/**
 * Opening the links in a live document's text, or in a drawing of a deck's
 * slide: `open` opens one, first asking when it leaves the app and its
 * address hasn't been shown, and `leaving` is the dialog that asks.
 */
export function useLinkOpening() {
	// The address stays once the dialog closes, so the dialog still shows it while it fades out.
	const [asking, setAsking] = useState<{ href: string; open: boolean }>();
	/** Opens `href`, first asking when it leaves the app and its address hasn't been shown. */
	function open(href: string, { addressShown }: { addressShown: boolean }) {
		if (!linkMayGoTo(href)) return;
		if (addressShown || isInApp(href)) openInNewTab(href);
		else setAsking({ href, open: true });
	}
	const leaving = asking && (
		<LeavingDialog
			href={asking.href}
			wording={LINK_WORDING}
			open={asking.open}
			onOpenChange={(opening) => setAsking((current) => current && { ...current, open: opening })}
		/>
	);
	return { open, leaving };
}

/**
 * Whether a click on `link`, where the text can't be edited, opens it. A
 * click with the main or middle button does, unless Shift or Alt is held, or
 * a plain click ends a drag that selected the link's words.
 */
export function opensUneditableLink(click: MouseEvent, link: Element): boolean {
	if (click.button > 1 || click.shiftKey || click.altKey) return false;
	if (click.button === 1 || click.ctrlKey || click.metaKey) return true;
	return !endsSelecting(click, link);
}

/**
 * Whether `click` ends a drag that selected words of `link`. A click from a
 * key or a screen reader comes with no count of presses, and never does.
 */
function endsSelecting(click: MouseEvent, link: Element): boolean {
	if (click.detail === 0) return false;
	const selection = window.getSelection();
	return (
		selection !== null &&
		selection.rangeCount > 0 &&
		selection.toString() !== "" &&
		selection.getRangeAt(0).intersectsNode(link)
	);
}

/** Opens `href` in a new tab that gets no referrer and no hold on this one. */
function openInNewTab(href: string): void {
	window.open(href, "_blank", "noopener,noreferrer");
}
