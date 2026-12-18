import { type ReactNode, useCallback, useState } from "react";

const FADE_LINES = 0.75;

/**
 * Clip noninteractive content after a readable preview. The caller supplies
 * the text or structured content and a way to reach it in full. A line is
 * measured in the surrounding type, so a table row may span several lines.
 */
export function OverflowFade({
	as: Tag = "div",
	children,
	lines = 3,
	expanded = false,
	onOverflowChange,
}: {
	/** Use span for phrasing content inside a button. */
	as?: "div" | "span";
	children: ReactNode;
	/** Fully readable lines before the start of the next line fades. */
	lines?: number;
	/** Show the full content while continuing to measure the preview. */
	expanded?: boolean;
	/** Whether the collapsed preview would clip any content. */
	onOverflowChange?: (overflowing: boolean) => void;
}) {
	if (!Number.isInteger(lines) || lines < 1)
		throw new RangeError("lines must be a positive integer");
	const [overflowing, setOverflowing] = useState(false);
	const previewLines = lines + FADE_LINES;

	const observeContent = useCallback(
		(element: HTMLElement | null) => {
			if (!element) return;
			// The outside stops growing at the cap. Observe the natural height inside it.
			const measure = () => {
				const lineHeight = Number.parseFloat(getComputedStyle(element).lineHeight);
				const clipped = element.offsetHeight > previewLines * lineHeight;
				setOverflowing(clipped);
				onOverflowChange?.(clipped);
			};
			measure();
			const observer = new ResizeObserver(measure);
			observer.observe(element);
			return () => observer.disconnect();
		},
		[previewLines, onOverflowChange],
	);

	return (
		<Tag
			className="block overflow-hidden"
			style={
				overflowing && !expanded
					? {
							maxHeight: `${previewLines}lh`,
							maskImage: `linear-gradient(black ${lines}lh, transparent)`,
						}
					: undefined
			}
		>
			<Tag ref={observeContent} className="flow-root">
				{children}
			</Tag>
		</Tag>
	);
}
