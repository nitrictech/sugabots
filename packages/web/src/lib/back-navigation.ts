import { deepEqual, useCanGoBack, useRouter } from "@tanstack/react-router";
import type { MouseEvent } from "react";
import { pageBehind, type TrailPage } from "@/lib/history-trail.ts";

/**
 * Leaving a page as a phone's own Back leaves it, which every Back and every
 * way out of a page goes through. `home` is where the page lives, and
 * `toHome` goes there in this page's place, so home's own Back never returns
 * here.
 *
 * - `leave(toHome)` goes back to the page this one was opened from, which
 *   could be anywhere, as Back does, so a chat opened from Home goes back to
 *   Home; or `toHome` when this page was the first one opened.
 * - `leaveFor(isHome, toHome)` goes back only when the page behind is home,
 *   as `isHome` tells it, and otherwise `toHome`: for a page that is gone,
 *   whose Back would otherwise return to it, or a run that must close onto
 *   the chat it is in rather than whatever was open before it.
 * - `label(home)` names where `leave` goes: plainly "Back" to the opener, or
 *   "Back to" `home`.
 */
export function useLeave() {
	const router = useRouter();
	const opened = useCanGoBack();
	const leave = (toHome: () => void) => {
		if (router.history.canGoBack()) router.history.back();
		else toHome();
	};
	const leaveFor = (isHome: (page: TrailPage) => boolean, toHome: () => void) => {
		const behind = pageBehind(router.history, router.state.location);
		if (behind && isHome(behind)) router.history.back();
		else toHome();
	};
	/**
	 * `leaveFor` the page at `href`, such as the list a deleted thing was in:
	 * the same path, and the same search, which names a page open over it, such as settings.
	 */
	const leaveForPage = (href: string) => {
		const { pathname, search } = new URL(href, window.location.origin);
		const searchOfPage = router.options.parseSearch(search);
		leaveFor(
			(page) => page.pathname === pathname && deepEqual(page.search, searchOfPage),
			() => void router.navigate({ href, replace: true }),
		);
	};
	return {
		label: (home: string) => (opened ? "Back" : `Back to ${home}`),
		leave,
		leaveFor,
		leaveForPage,
	};
}

/**
 * The click of a Back link to the page this one sits under: back through
 * history when that page is the one behind, so the browser's Back afterwards
 * does not reopen this one, and otherwise to it in this page's place. A click
 * that opens a new tab, or that a phone's Back has already taken, is left alone.
 */
export function useBackToLinkedPage(): (event: MouseEvent<HTMLAnchorElement>) => void {
	const { leaveForPage } = useLeave();
	return (event) => {
		if (event.defaultPrevented || !isPlainClick(event)) return;
		event.preventDefault();
		leaveForPage(event.currentTarget.href);
	};
}

/**
 * Whether `event` is a plain click, to follow in this tab: a modified or
 * middle click on a Back link is left to the browser, which opens the link's
 * page in a new tab.
 */
export function isPlainClick(event: MouseEvent): boolean {
	return event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
}
