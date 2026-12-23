import { useSyncExternalStore } from "react";

/** Tailwind's `md`, where a phone layout gives way to wider controls. */
export const SIDE_BY_SIDE = "(min-width: 48rem)";

/** Whether the viewport matches `query` at this moment, for a starting value. */
export function matchesMedia(query: string): boolean {
	return window.matchMedia(query).matches;
}

/** Whether the viewport matches `query` now, following it as the window changes. */
export function useMediaQuery(query: string): boolean {
	return useSyncExternalStore(
		(onChange) => {
			const list = window.matchMedia(query);
			list.addEventListener("change", onChange);
			return () => list.removeEventListener("change", onChange);
		},
		() => window.matchMedia(query).matches,
		() => false,
	);
}

/** Use Nova's small buttons on desktop and keep the larger default tap target on phones. */
export function useButtonSize(): "sm" | "default" {
	return useMediaQuery(SIDE_BY_SIDE) ? "sm" : "default";
}
