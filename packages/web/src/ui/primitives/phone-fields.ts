/** The keyboard can shrink a page or dialog after the browser has scrolled to the field. */
export function keepFocusedFieldInView(frame: HTMLElement | null) {
	if (!frame) return;
	const observer = new ResizeObserver(() => {
		frame
			.querySelector("input:read-write:focus, textarea:read-write:focus")
			?.scrollIntoView({ block: "nearest", inline: "nearest" });
	});
	observer.observe(frame);
	return () => observer.disconnect();
}
