import { cn } from "cn";
import type { ContentProps } from "./content.ts";

const variants = {
	background: "bg-background text-foreground",
	muted: "bg-muted",
	floating: "bg-popover text-popover-foreground shadow-md",
	card: "overflow-hidden rounded-xl border bg-card text-card-foreground",
};

const radii = {
	sm: "rounded-sm",
	md: "rounded-md",
	lg: "rounded-lg",
	xl: "rounded-xl",
	"2xl": "rounded-2xl",
	"3xl": "rounded-3xl",
};

const horizontal = {
	0: "px-0",
	1: "px-1",
	2: "px-2",
	3: "px-3",
	3.5: "px-3.5",
	4: "px-4",
	5: "px-5",
	6: "px-6",
	8: "px-8",
};
const vertical = {
	0: "py-0",
	1: "py-1",
	2: "py-2",
	3: "py-3",
	3.5: "py-3.5",
	4: "py-4",
	5: "py-5",
	6: "py-6",
	8: "py-8",
};
type Padding = keyof typeof horizontal & keyof typeof vertical;

/**
 * Give a region a background, border or rounded corners. Use the card variant for
 * rows that share an outer border and the floating variant for a toolbar that floats over
 * the page and places itself. Use Card for a header, content and actions.
 * Keep the surface passive. A ListRow inside it can open a link or run an action.
 */
export function Surface({
	as: Tag = "div",
	variant = "background",
	padding,
	radius,
	border,
	className,
	...props
}: ContentProps & {
	as?: "div" | "main" | "section" | "article" | "aside";
	/** Pass one spacing step for all sides or set each axis. Omitted axes have no padding. */
	padding?: Padding | { x?: Padding; y?: Padding };
} & (
		| { variant: "card"; radius?: never; border?: never }
		| {
				variant?: "background" | "muted" | "floating";
				radius?: keyof typeof radii;
				border?: boolean;
		  }
	)) {
	const { x, y } = typeof padding === "number" ? { x: padding, y: padding } : (padding ?? {});
	return (
		<Tag
			{...props}
			className={cn(
				variants[variant],
				border && "border",
				radius && radii[radius],
				x !== undefined && horizontal[x],
				y !== undefined && vertical[y],
				className,
			)}
		/>
	);
}
