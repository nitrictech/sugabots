import { createContext, use, useState } from "react";

/**
 * The cookie shadcn's SidebarProvider writes each time the sidebar opens or
 * closes (its `SIDEBAR_COOKIE_NAME`). Reading it back is left to the app.
 */
export const SIDEBAR_COOKIE = "sidebar_state";

/**
 * From a tablet up, a window with too little room for both of the sidebar's
 * columns beside a chat and its details. The sidebar opens over the page there.
 */
export const SIDEBAR_OVER_PAGE = "(min-width: 48rem) and (width < 68rem)";

/** Whether the desktop sidebar is open, starting as it was last left on this device. */
export function useRememberedSidebarOpen(): [boolean, (open: boolean) => void] {
	return useState(() => readSidebarCookie() !== "false");
}

function readSidebarCookie(): string | undefined {
	const prefix = `${SIDEBAR_COOKIE}=`;
	return document.cookie
		.split("; ")
		.find((cookie) => cookie.startsWith(prefix))
		?.slice(prefix.length);
}

/** The shell's way to put the sidebar away; absent outside the shell, as in a page's story or test. */
const HideSidebarContext = createContext<(() => void) | undefined>(undefined);

export const HideSidebarProvider = HideSidebarContext.Provider;

/** Puts the sidebar away, for a chat in it double-clicked: the first click opens the chat, the second leaves it the room. Nothing outside the shell. */
export function useHideSidebar(): () => void {
	const hide = use(HideSidebarContext);
	return () => hide?.();
}

/** Whether the page is in the shell, beside its sidebar, rather than alone in a story or test. */
export function useInShell(): boolean {
	return use(HideSidebarContext) !== undefined;
}
