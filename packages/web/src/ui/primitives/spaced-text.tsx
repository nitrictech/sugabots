import { cn } from "cn";
import { Fragment, type ReactNode } from "react";

/**
 * Show short details on one line, such as who uploaded a file and when.
 * The gap between details is wider than a word space. A real space keeps them
 * separate for screen readers and in copied text. Use `Item` for a title with
 * a separate description.
 */
export function SpacedText({
	parts,
	className,
}: {
	/** Inline content. Skips `null`, `undefined`, `false` and empty strings. */
	parts: readonly ReactNode[];
	/** Use `block truncate` to keep the details on one line in a narrow row. */
	className?: string;
}) {
	const shown = parts.filter(
		(part) => part !== null && part !== undefined && part !== false && part !== "",
	);
	if (shown.length === 0) return null;
	return (
		<span className={className}>
			{shown.map((part, index) => (
				// biome-ignore lint/suspicious/noArrayIndexKey: the parts are fixed for a render and never reorder.
				<Fragment key={index}>
					{index > 0 && " "}
					<span className={cn(index > 0 && "ms-2")}>{part}</span>
				</Fragment>
			))}
		</span>
	);
}
