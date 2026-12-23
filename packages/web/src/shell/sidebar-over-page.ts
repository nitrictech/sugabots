import { useLocation, useMatches } from "@tanstack/react-router";
import { type MouseEvent, type RefObject, useEffect, useRef } from "react";
import { isCommandKey } from "@/lib/shortcuts.ts";
import { useNestedSidebarOpen } from "@/shell/Sidebar.tsx";

/** The button in a page's header that opens and closes the sidebar, as shadcn's `SidebarTrigger` marks it. */
const TOGGLE = '[data-sidebar="trigger"]';

/** Each way into search, as `useSearchTrigger` marks it. */
const SEARCH_TRIGGER = "[data-search-trigger]";

/**
 * Closes a sidebar open over the page once the member is done with it: on
 * Escape, on a press or Tab into the page, on opening search, and on choosing a
 * chat or another page. Going to another project or bot keeps it open, to
 * choose from the second column. Menus and dialogs opened from the sidebar are
 * drawn outside it and the page, so they keep their own keys and presses.
 *
 * Focus moves into the sidebar as it opens, since the sidebar comes before the
 * toggle in the tab order. It returns to the toggle on closing, unless the
 * member has moved to the page.
 *
 * Give the click handler returned to the panel holding the sidebar.
 */
export function useSidebarOverPage({
	open,
	setOpen,
	sidebar,
	page,
}: {
	/** Whether the sidebar is open over the page, rather than closed or beside it. */
	open: boolean;
	setOpen: (open: boolean) => void;
	sidebar: RefObject<HTMLElement | null>;
	page: RefObject<HTMLElement | null>;
}): (event: MouseEvent<HTMLElement>) => void {
	const pathname = useLocation({ select: (location) => location.pathname });
	const shownPage = useMatches({ select: (matches) => matches.at(-1)?.pathname });
	const hasSecondColumn = useNestedSidebarOpen();

	useEffect(() => {
		if (open)
			sidebar.current?.querySelector<HTMLElement>("a, button")?.focus({ preventScroll: true });
	}, [open, sidebar]);

	const previousPage = useRef(shownPage);
	useEffect(() => {
		if (previousPage.current === shownPage) return;
		previousPage.current = shownPage;
		if (open && !hasSecondColumn) setOpen(false);
	}, [shownPage, hasSecondColumn, open, setOpen]);

	useEffect(() => {
		if (!open) return;
		function isInPage(target: EventTarget | null): target is Element {
			return (
				target instanceof Element &&
				page.current?.contains(target) === true &&
				!target.closest(TOGGLE)
			);
		}
		function onKeyDown(event: KeyboardEvent) {
			const { target } = event;
			const inPopup =
				target instanceof Element &&
				target !== document.body &&
				!sidebar.current?.contains(target) &&
				!page.current?.contains(target);
			if (inPopup || event.isComposing) return;
			if (event.key === "Escape") {
				// A menu can be open for a frame before focus moves off its trigger.
				if (target instanceof Element && target.closest('[aria-haspopup][aria-expanded="true"]'))
					return;
				// Ahead of a panel in the page, whose header holds the toggle and which Escape closes too.
				event.preventDefault();
				event.stopPropagation();
			} else if (!isCommandKey(event, "k")) return;
			setOpen(false);
			focusToggle(page);
		}
		function onKeyUp(event: KeyboardEvent) {
			if (event.key === "Tab" && isInPage(event.target)) setOpen(false);
		}
		function onPointerDown(event: PointerEvent) {
			if (isInPage(event.target)) setOpen(false);
		}
		// A press in an embedded page is only that page's to see, but it takes the focus from this one.
		function onBlur() {
			const focused = document.activeElement;
			if (focused instanceof HTMLIFrameElement && isInPage(focused)) setOpen(false);
		}
		window.addEventListener("keydown", onKeyDown, { capture: true });
		window.addEventListener("keyup", onKeyUp, { capture: true });
		window.addEventListener("pointerdown", onPointerDown, { capture: true });
		window.addEventListener("blur", onBlur);
		return () => {
			window.removeEventListener("keydown", onKeyDown, { capture: true });
			window.removeEventListener("keyup", onKeyUp, { capture: true });
			window.removeEventListener("pointerdown", onPointerDown, { capture: true });
			window.removeEventListener("blur", onBlur);
		};
	}, [open, setOpen, sidebar, page]);

	return (event) => {
		if (!open || !(event.target instanceof Element)) return;
		if (!event.target.closest(SEARCH_TRIGGER) && !choosesPage(event, pathname)) return;
		setOpen(false);
		focusToggle(page);
	};
}

function focusToggle(page: RefObject<HTMLElement | null>): void {
	page.current?.querySelector<HTMLElement>(TOGGLE)?.focus({ preventScroll: true });
}

/**
 * Whether a click in the sidebar, or in a menu opened from it, chose a chat or
 * another page to show here, rather than another project or bot to look through.
 */
function choosesPage(event: MouseEvent<HTMLElement>, pathname: string): boolean {
	const link = event.target instanceof Element ? event.target.closest("a") : null;
	// The router prevents the default only for a link it opens in this tab.
	if (!link || !event.defaultPrevented) return false;
	// A section link can move within the directory already beneath the sidebar.
	if (link.hash) return true;
	const column = link.closest<HTMLElement>("[data-sidebar-column]")?.dataset.sidebarColumn;
	// A menu is drawn outside its column. Settings, which one can open, leave the page as it is.
	return column === undefined ? link.pathname !== pathname : column === "details";
}
