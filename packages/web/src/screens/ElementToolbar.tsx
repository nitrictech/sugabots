import { type ReactNode, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";

export function ElementToolbar({ anchor, children }: { anchor: HTMLElement; children: ReactNode }) {
	const toolbar = useRef<HTMLFieldSetElement>(null);
	const viewport = anchor.closest<HTMLElement>('[aria-label="Board viewport"]')?.parentElement;
	useLayoutEffect(() => {
		const bar = toolbar.current;
		if (!bar || !viewport) return;
		let frame = 0;
		// Board pan and zoom move the anchor with a CSS transform without resizing it.
		function position() {
			if (!bar || !viewport) return;
			const selection = anchor.getBoundingClientRect();
			const bounds = viewport.getBoundingClientRect();
			const gap = 8;
			const left = Math.max(
				0,
				Math.min(
					selection.left + selection.width / 2 - bounds.left - bar.offsetWidth / 2,
					bounds.width - bar.offsetWidth,
				),
			);
			const above = selection.top - bounds.top - bar.offsetHeight - gap;
			const top =
				above >= 0
					? above
					: Math.min(bounds.height - bar.offsetHeight, selection.bottom - bounds.top + gap);
			bar.style.transform = `translate(${left}px, ${Math.max(0, top)}px)`;
			bar.hidden =
				selection.bottom < bounds.top ||
				selection.top > bounds.bottom ||
				selection.right < bounds.left ||
				selection.left > bounds.right;
			frame = requestAnimationFrame(position);
		}
		position();
		return () => cancelAnimationFrame(frame);
	}, [anchor, viewport]);
	return (
		viewport &&
		createPortal(
			<fieldset
				ref={toolbar}
				aria-label="Element toolbar"
				className="absolute top-0 left-0 z-20 flex w-max items-center gap-1 rounded-lg border bg-popover p-1 text-popover-foreground shadow-md"
			>
				{children}
			</fieldset>,
			viewport,
		)
	);
}
