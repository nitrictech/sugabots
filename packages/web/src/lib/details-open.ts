import { useCallback, useState } from "react";
import { readStored, writeStored } from "@/lib/browser-storage.ts";
import { matchesMedia, PANEL_BESIDE } from "@/lib/media.ts";

const STORAGE_KEY = "sugabots-details-open";

/**
 * Whether a chat's details panel is open, remembered on this device: closing
 * it keeps it closed for every chat opened after, until it is opened again.
 * It starts open only where it sits beside the chat; on a smaller screen it
 * would cover it, so there it starts closed whatever was remembered.
 */
export function useDetailsOpen(): [boolean, (open: boolean) => void] {
	const [open, setOpen] = useState(() => matchesMedia(PANEL_BESIDE) && wasLeftOpen());
	const change = useCallback((next: boolean) => {
		setOpen(next);
		// Only where it sits beside the chat: closing it over the chat on a phone is not a preference.
		if (!matchesMedia(PANEL_BESIDE)) return;
		writeStored(STORAGE_KEY, next ? null : "closed");
	}, []);
	return [open, change];
}

/** Open unless it was last closed; open is the default, so only closed is stored. */
function wasLeftOpen(): boolean {
	return readStored(STORAGE_KEY) !== "closed";
}
