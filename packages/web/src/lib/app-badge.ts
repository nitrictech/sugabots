import { useEffect } from "react";

/** Keep the installed app's badge across page changes and clear it on leaving the workspace. */
export function useAppBadge(count: number) {
	useEffect(() => () => showOnIcon(0), []);
	useEffect(() => {
		// Sets the icon straight to the new count: clearing it first, between two counts, would flicker.
		showOnIcon(count);
	}, [count]);
}

/**
 * Shows `count` on the installed app's icon. Zero clears it, including a
 * badge from before a reload, which the icon keeps.
 */
function showOnIcon(count: number) {
	if (!("setAppBadge" in navigator)) return;
	const showing = count > 0 ? navigator.setAppBadge(count) : navigator.clearAppBadge();
	// Either may be rejected; the title still shows the badge.
	showing.catch(() => {});
}
