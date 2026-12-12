import type { ComponentProps, ReactElement, ReactNode } from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/primitives/tooltip.tsx";

/** A tooltip saying `label` about the one control it wraps, which is its trigger. */
export function Tip({
	children,
	label,
	side = "bottom",
	align,
	delay,
	closeOnClick,
	...props
}: ComponentProps<typeof Tooltip> &
	Pick<ComponentProps<typeof TooltipTrigger>, "delay" | "closeOnClick"> &
	Pick<ComponentProps<typeof TooltipContent>, "side" | "align"> & {
		label: ReactNode;
		children: ReactElement;
	}) {
	return (
		<Tooltip {...props}>
			<TooltipTrigger render={children} delay={delay} closeOnClick={closeOnClick} />
			<TooltipContent side={side} align={align}>
				{label}
			</TooltipContent>
		</Tooltip>
	);
}
