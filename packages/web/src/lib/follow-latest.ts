import { type RefObject, useEffect, useState } from "react";

/**
 * Follow new content until the reader scrolls back. When a phone keyboard
 * opens, the composer can shrink too, so keep the reader's distance from
 * the latest message using the change in the full scroll range.
 */
export function keepFootInView(viewport: HTMLElement, following: RefObject<boolean>): () => void {
	if (typeof ResizeObserver === "undefined") return () => {};
	let previousHeight = viewport.clientHeight;
	let previousEnd = viewport.scrollHeight - previousHeight;
	const observer = new ResizeObserver(() => {
		const height = viewport.clientHeight;
		const end = viewport.scrollHeight - height;
		if (following.current) viewport.scrollTop = end;
		else if (height !== previousHeight) viewport.scrollTop += end - previousEnd;
		previousHeight = height;
		previousEnd = end;
	});
	observer.observe(viewport);
	for (const child of viewport.children) observer.observe(child);
	return () => observer.disconnect();
}

/**
 * Loads what came before with `load`, keeping what `viewport` shows where it
 * is: the older items arrive above it, so it is scrolled down by their height.
 */
export async function loadOlderKeepingPlace(
	viewport: HTMLElement | null,
	load: () => Promise<unknown>,
): Promise<void> {
	const height = viewport?.scrollHeight ?? 0;
	const top = viewport?.scrollTop ?? 0;
	await load();
	requestAnimationFrame(() => {
		if (viewport) viewport.scrollTop = top + viewport.scrollHeight - height;
	});
}

/** How many frames a log waits to reach its latest before it is shown wherever it is. */
const SETTLE_FRAMES = 30;

/**
 * Whether `viewport`, opened at its latest once `ready`, has got there. Until
 * then it scrolls there again each frame, as what is in it settles: Safari can
 * draw a chat's first frames before scrolling it, showing its top for a moment.
 * It counts as settled once the viewer stops `following`, or after a moment
 * regardless, so a log never stays hidden.
 */
export function useSettledAtLatest(
	viewport: RefObject<HTMLElement | null>,
	following: RefObject<boolean>,
	ready: boolean,
): boolean {
	const [settled, setSettled] = useState(false);
	useEffect(() => {
		if (settled || !ready) return;
		let framesLeft = SETTLE_FRAMES;
		let frame = requestAnimationFrame(function check() {
			if (framesLeft === 0 || !following.current) {
				setSettled(true);
				return;
			}
			framesLeft -= 1;
			// Not mounted yet, as while the rest of the chat loads: wait for it rather
			// than stopping, which would leave the log hidden for good.
			const element = viewport.current;
			if (!element) {
				frame = requestAnimationFrame(check);
				return;
			}
			if (element.scrollHeight - element.scrollTop - element.clientHeight < 1) {
				setSettled(true);
				return;
			}
			element.scrollTop = element.scrollHeight;
			frame = requestAnimationFrame(check);
		});
		return () => cancelAnimationFrame(frame);
	}, [settled, ready, viewport, following]);
	return settled;
}
