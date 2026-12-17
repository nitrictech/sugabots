import { ChevronDown, ChevronUp } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Button } from "./button.tsx";
import { Stack } from "./layout.tsx";
import { Text } from "./typography.tsx";

const FADE_LINES = 0.75;

/**
 * Preview plain text in place. Complete lines stay readable and the start of
 * the next line fades out. Show more appears only when the text wraps or
 * breaks onto more lines than the preview allows.
 */
export function ExpandableText({
	children,
	lines = 3,
}: {
	/** Plain text with its original line breaks. */
	children: string;
	/** Number of fully readable lines before the fade. Defaults to three. */
	lines?: number;
}) {
	if (!Number.isInteger(lines) || lines < 1)
		throw new RangeError("lines must be a positive integer");
	const id = useId();
	const text = useRef<HTMLSpanElement>(null);
	const [state, setState] = useState<"fits" | "collapsed" | "expanded">("fits");

	useLayoutEffect(() => {
		const element = text.current;
		if (!element) return;
		const measure = () => {
			const lineHeight = Number.parseFloat(getComputedStyle(element).lineHeight);
			// scrollHeight rounds to whole pixels, even when a line is a fraction of a pixel tall.
			const lineCount = Math.round(element.scrollHeight / lineHeight);
			if (lineCount <= lines) {
				setState("fits");
				return;
			}
			setState((current) => (current === "expanded" ? current : "collapsed"));
		};
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(element);
		return () => observer.disconnect();
	}, [lines]);

	const expanded = state === "expanded";
	return (
		<Stack gap={1} className="min-w-0">
			<Text as="p" id={id}>
				<span
					ref={text}
					className="block overflow-hidden whitespace-pre-wrap wrap-anywhere"
					style={
						state === "collapsed"
							? {
									maxHeight: `${lines + FADE_LINES}lh`,
									maskImage: `linear-gradient(black ${lines}lh, transparent)`,
								}
							: undefined
					}
				>
					{children}
				</span>
			</Text>
			{state !== "fits" && (
				<Button
					variant="ghost"
					size="sm"
					className="self-start"
					aria-controls={id}
					aria-expanded={expanded}
					onClick={({ currentTarget }) => {
						if (!expanded) {
							setState("expanded");
							return;
						}
						// Folding a long paragraph can move the focused button above the viewport.
						flushSync(() => setState("collapsed"));
						currentTarget.scrollIntoView({ block: "nearest" });
					}}
				>
					{expanded ? "Show less" : "Show more"}
					{expanded ? <ChevronUp aria-hidden /> : <ChevronDown aria-hidden />}
				</Button>
			)}
		</Stack>
	);
}
