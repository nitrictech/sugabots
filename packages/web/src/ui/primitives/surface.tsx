import { cn } from "cn";
import type { ContentProps } from "./content.ts";

const tones = {
	background: "bg-background text-foreground",
	muted: "bg-muted",
	card: "bg-card text-card-foreground",
};

const radii = {
	sm: "rounded-sm",
	md: "rounded-md",
	lg: "rounded-lg",
	xl: "rounded-xl",
	"2xl": "rounded-2xl",
};

const horizontal = { 0: "px-0", 1: "px-1", 2: "px-2", 3: "px-3", 4: "px-4", 6: "px-6", 8: "px-8" };
const vertical = { 0: "py-0", 1: "py-1", 2: "py-2", 3: "py-3", 4: "py-4", 6: "py-6", 8: "py-8" };
type Padding = keyof typeof horizontal & keyof typeof vertical;

/**
 * Give a region a background, border or rounded corners. Use Stack or Row for spacing alone.
 * Use Card for a group with a header, body or actions. Name a section with a heading and
 * aria-labelledby. Keep interactive controls inside the region.
 */
export function Surface({
	as: Tag = "div",
	tone = "background",
	padding,
	radius,
	border,
	className,
	...props
}: ContentProps & {
	as?: "div" | "main" | "section" | "article" | "aside";
	/** Muted surfaces inherit the surrounding text color. */
	tone?: keyof typeof tones;
	/** Pass one spacing step for all sides or set each axis. Omitted axes have no padding. */
	padding?: Padding | { x?: Padding; y?: Padding };
	/** Leave unset for square corners. */
	radius?: keyof typeof radii;
	border?: boolean;
}) {
	const { x, y } = typeof padding === "number" ? { x: padding, y: padding } : (padding ?? {});
	return (
		<Tag
			{...props}
			className={cn(
				tones[tone],
				border && "border",
				radius && radii[radius],
				x !== undefined && horizontal[x],
				y !== undefined && vertical[y],
				className,
			)}
		/>
	);
}
