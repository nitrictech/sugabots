import { useState } from "react";
import { readStored, writeStored } from "@/lib/browser-storage.ts";

const STORAGE_KEY_PREFIX = "sugabots-pane-width:";

/**
 * How narrow a list beside the open page may be, in pixels: the settings
 * navigation's at its narrowest.
 */
export const LIST_MIN_WIDTH_PX = 280;

/**
 * How wide the viewer last dragged a pane, in pixels, remembered by `name` on
 * this device, and the way to change it; undefined until they first do.
 */
export function usePaneWidth(name: string): [number | undefined, (width: number) => void] {
	const key = STORAGE_KEY_PREFIX + name;
	const [width, setWidth] = useState(() => storedWidth(key));
	const change = (next: number) => {
		const rounded = Math.round(next);
		setWidth(rounded);
		writeStored(key, String(rounded));
	};
	return [width, change];
}

function storedWidth(key: string): number | undefined {
	const stored = Number(readStored(key));
	return Number.isFinite(stored) && stored > 0 ? stored : undefined;
}
