import { createContext, use, useState } from "react";
import { readStored, writeStored } from "@/lib/browser-storage.ts";

const STORAGE_KEY = "sugabots-sidebar-hidden";

/** Whether the sidebar is open, and the way to change it, remembered on this device. */
export function useStoredSidebarOpen(): [boolean, (open: boolean) => void] {
	const [open, setOpen] = useState(() => readStored(STORAGE_KEY) !== "true");
	return [
		open,
		(next: boolean) => {
			setOpen(next);
			writeStored(STORAGE_KEY, String(!next));
		},
	];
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
