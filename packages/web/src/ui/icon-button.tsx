import { useRender } from "@base-ui/react/use-render";
import { cn } from "cn";
import type { ComponentProps, ReactNode } from "react";
import { buttonVariants } from "@/ui/button.tsx";
import { Tooltip } from "@/ui/tooltip.tsx";

export interface IconButtonProps extends Omit<ComponentProps<"button">, "children"> {
	/** Names the button for assistive technology, and is the tooltip text. */
	label: string;
	children: ReactNode;
	variant?: "ghost" | "secondary" | "outline" | "destructive";
	size?: "icon" | "icon-xs" | "icon-sm" | "icon-lg";
	/** A circle, unless it sits in a bar or toolbar of squared controls. */
	shape?: "round" | "square";
	side?: "top" | "bottom";
	/**
	 * False for a button whose tooltip falls over another control: the pointer
	 * then passes through the tooltip to that control, rather than holding the
	 * tooltip open over it.
	 */
	tooltipHoverable?: boolean;
	/** Render this element instead of a `<button>`, for a link or a dialog's own close drawn as an icon button. */
	render?: useRender.RenderProp;
}

/** A button that is only an icon, drawn as `Button` is, so `label` names it and is its tooltip. */
export function IconButton({
	label,
	variant = "ghost",
	size = "icon-sm",
	shape = "round",
	side = "bottom",
	tooltipHoverable = true,
	render,
	className,
	...props
}: IconButtonProps) {
	const button = useRender({
		render,
		defaultTagName: "button",
		props: {
			// Omitted, not undefined, with `render`: undefined would erase a rendered
			// close's own type="button", so it would submit its form.
			...(render ? {} : { type: "button" as const }),
			"aria-label": label,
			className: cn(
				buttonVariants({ variant, size }),
				shape === "round" && "rounded-full",
				className,
			),
			...props,
		},
	});
	return (
		<Tooltip label={label} side={side} disableHoverablePopup={!tooltipHoverable}>
			{button}
		</Tooltip>
	);
}
