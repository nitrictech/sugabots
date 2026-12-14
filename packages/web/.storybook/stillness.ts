/** How long the page must go unchanged before it counts as still. */
const STILL_FOR_MS = 200;
/** How long a story may keep changing before the wait fails. */
const STILLNESS_LIMIT_MS = 5_000;

/**
 * Waits until nothing in the page has changed or scrolled for
 * {@link STILL_FOR_MS}, so what reads the page next reads it settled. A play
 * function ends once it has seen what it tests, which can be before the page
 * finishes changing, such as a chat still scrolling to its latest or a menu
 * still closing; on a busy machine that window is wide enough for a check to
 * land in. Rejects if the page never settles, naming what it waited `after`
 * and the `reader` that would have read it mid-change.
 */
export function waitForStillness({
	after,
	reader,
}: {
	after: string;
	reader: string;
}): Promise<void> {
	return new Promise((resolve, reject) => {
		let stillTimer: ReturnType<typeof setTimeout> | undefined;
		const observer = new MutationObserver(restart);
		const limitTimer = setTimeout(
			() =>
				stop(() =>
					reject(
						new Error(
							`The story was still changing ${STILLNESS_LIMIT_MS}ms after ${after}, so ${reader} would read it mid-change.`,
						),
					),
				),
			STILLNESS_LIMIT_MS,
		);
		function restart() {
			clearTimeout(stillTimer);
			stillTimer = setTimeout(() => stop(resolve), STILL_FOR_MS);
		}
		function stop(settle: () => void) {
			observer.disconnect();
			document.removeEventListener("scroll", restart, { capture: true });
			clearTimeout(stillTimer);
			clearTimeout(limitTimer);
			settle();
		}
		observer.observe(document.body, {
			subtree: true,
			childList: true,
			attributes: true,
			characterData: true,
		});
		document.addEventListener("scroll", restart, { capture: true, passive: true });
		restart();
	});
}
