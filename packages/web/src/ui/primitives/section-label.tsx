import { useRender } from "@base-ui/react/use-render";
import { cn } from "cn";
import type { ReactNode } from "react";

/**
 * The quiet heading over a group of rows: a settings group's name, a sidebar's
 * or a panel's section, a menu's group of items. `className` places it.
 */
export function SectionLabel({
	headingLevel,
	render,
	id,
	className,
	children,
}: {
	/** A heading of this level; without one, a `div`, or what `render` gives, such as a menu's group label. */
	headingLevel?: 2 | 3;
	render?: useRender.RenderProp;
	id?: string;
	className?: string;
	children: ReactNode;
}) {
	return useRender({
		render,
		defaultTagName: headingLevel === 2 ? "h2" : headingLevel === 3 ? "h3" : "div",
		props: {
			className: cn("m-0 font-medium text-subtle-foreground text-xs", className),
			children,
			// Only when given, so an element from `render` keeps the id it makes itself, as a popover's title does to name it.
			...(id && { id }),
		},
	});
}
