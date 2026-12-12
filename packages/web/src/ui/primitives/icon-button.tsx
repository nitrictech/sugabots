import { useRender } from "@base-ui/react/use-render";
import { cn } from "cn";
import type { ComponentProps, ReactNode } from "react";
import { buttonVariants } from "@/ui/primitives/button.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/primitives/tooltip.tsx";

export interface IconButtonProps extends Omit<ComponentProps<"button">, "children"> {
	/** Names the button for assistive technology, and is the tooltip text. */
	label: string;
	children: ReactNode;
	variant?: "ghost" | "secondary" | "outline" | "destructive";
	size?: "icon" | "icon-xs" | "icon-sm" | "icon-lg";
	/** A circle, unless it sits in a bar or toolbar of squared controls. */
	shape?: "round" | "square";
	/** For a control in a page's header: on a phone, where the header floats over the page, round on glass at 44px, as Back is there. */
	floatsOnPhone?: boolean;
	side?: "top" | "bottom";
	/** Render this element instead of a `<button>`, for a link or a dialog's own close drawn as an icon button. */
	render?: useRender.RenderProp;
}

/** How a header's control floats over a phone's page, darker while pressed or while the menu it opens is open. */
export const FLOATING_ON_PHONE =
	"max-md:size-11 max-md:rounded-full max-md:text-foreground max-md:glass max-md:[&_svg:not([class*='size-'])]:size-5 max-md:active:bg-foreground/10 max-md:data-popup-open:bg-foreground/10";

/**
 * How an icon button shows that what it toggles is on, or that the page it links to is the one
 * open. Said again for hover, or the button's own hover shade would replace this one.
 */
const SHADED_WHILE_ON =
	"aria-pressed:bg-accent aria-pressed:hover:bg-accent aria-[current=page]:bg-accent aria-[current=page]:hover:bg-accent";

/**
 * A button that is only an icon, drawn as `Button` is, so `label` names it and is its tooltip.
 * It is shaded while `aria-pressed` is true or `aria-current` is `page`.
 */
export function IconButton({
	label,
	variant = "ghost",
	size = "icon-sm",
	shape = "round",
	floatsOnPhone = false,
	side = "bottom",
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
				SHADED_WHILE_ON,
				floatsOnPhone && FLOATING_ON_PHONE,
				className,
			),
			...props,
		},
	});
	return (
		<Tooltip>
			<TooltipTrigger render={button} />
			<TooltipContent side={side}>{label}</TooltipContent>
		</Tooltip>
	);
}
