import { useRender } from "@base-ui/react/use-render";
import { ChevronLeft, ChevronLeft20, Plus, Plus20 } from "@nitric/suga-icons";
import { cn } from "cn";
import { type ComponentProps, type ReactElement, type ReactNode, useEffect, useState } from "react";

import { Button, buttonVariants } from "./button.tsx";
import { DropdownMenuTrigger } from "./dropdown-menu.tsx";
import { FLOATING_ON_PHONE } from "./icon-button.tsx";
import { SIDE_BY_SIDE, useButtonSize } from "./media.ts";
import { Spinner } from "./spinner.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "./tooltip.tsx";

/**
 * Use a link to return to a parent page, or onClick to go back a step within one page.
 * Keep routing and browser history in the screen. The label stays accessible on phones.
 */
export function PageBackLink({
	label,
	compact,
	autoFocus,
	render,
	onClick,
	disabled,
}: { label: string; compact?: boolean } & (
	| { render: ReactElement; onClick?: never; disabled?: never; autoFocus?: never }
	| { render?: never; onClick: () => void; disabled?: boolean; autoFocus?: boolean }
)) {
	return useRender({
		render,
		defaultTagName: "button",
		props: {
			...((!render || render.type === "button") && { type: "button" as const }),
			...(!render && { onClick, disabled, autoFocus }),
			className: cn(
				"focus-ring inline-flex items-center rounded-md font-medium text-sm text-primary disabled:text-muted-foreground",
				compact ? "gap-0.5" : "min-h-8 min-w-0 gap-1",
				"max-md:glass max-md:size-11 max-md:justify-center max-md:rounded-full max-md:text-foreground max-md:active:bg-foreground/10",
			),
			children: (
				<>
					{!compact && <ChevronLeft className="max-md:hidden" />}
					<ChevronLeft20 className={compact ? undefined : "md:hidden"} />
					<span className={cn("max-md:sr-only", !compact && "min-w-0 truncate")}>{label}</span>
				</>
			),
		},
	});
}

/** A portalled popup loses its anchor when CSS hides the trigger. Listen only while it is open. */
export function usePageMenu() {
	const [open, setOpen] = useState(false);
	useEffect(() => {
		if (!open) return;
		const layout = window.matchMedia(SIDE_BY_SIDE);
		const close = () => setOpen(false);
		layout.addEventListener("change", close);
		return () => layout.removeEventListener("change", close);
	}, [open]);
	return { open, onOpenChange: setOpen };
}

/** On a phone, a floating plus without the outline. */
const ADD_ON_PHONE = cn(FLOATING_ON_PHONE, "max-md:border-0 max-md:p-0");

export type PageAddAction =
	| (Omit<
			ComponentProps<typeof Button>,
			"children" | "className" | "variant" | "size" | "render"
	  > & { menu?: boolean; render?: never; pending?: boolean })
	| { render: ReactElement; menu?: never; onClick?: never; disabled?: never; pending?: never };

/**
 * Use the primary action for a list and outline for a group within a page.
 * In an empty state, keep the full label at every width. Otherwise phones use a 44px plus.
 * While pending, the spinner replaces the plus.
 * With `menu`, it opens the DropdownMenu around it. As another trigger's `render`, such as a
 * ComboboxTrigger's, it takes that trigger's props and ref.
 * Render an empty link with `render` when adding is a page of its own, so it opens in another tab
 * too: the button supplies the link's content.
 */
export function PageAddButton({
	children,
	empty = false,
	variant = "default",
	menu = false,
	pending = false,
	render,
	...props
}: { children: ReactNode; empty?: boolean; variant?: "default" | "outline" } & PageAddAction) {
	const buttonSize = useButtonSize();
	const className = empty ? "max-md:min-h-11" : ADD_ON_PHONE;
	const label = (
		<>
			{pending && <Spinner aria-hidden />}
			{!pending && !empty && (
				<>
					<Plus className="max-md:hidden" />
					<Plus20 className="md:hidden" />
				</>
			)}
			<span className={empty ? undefined : "max-md:sr-only"}>{children}</span>
		</>
	);
	const disabled = pending || props.disabled;
	const button = (
		<Button
			size={buttonSize}
			type="button"
			variant={variant}
			{...props}
			aria-busy={pending || undefined}
			disabled={disabled}
			className={className}
		>
			{label}
		</Button>
	);
	const trigger = render ? (
		// Use the link itself so a screen reader announces it as a link.
		<TooltipTrigger
			render={render}
			className={buttonVariants({ size: buttonSize, variant, className })}
		>
			{label}
		</TooltipTrigger>
	) : (
		<TooltipTrigger
			render={menu ? <DropdownMenuTrigger disabled={disabled} render={button} /> : button}
		/>
	);
	return (
		<Tooltip>
			{trigger}
			{!empty && (
				<TooltipContent side="bottom" className="md:hidden">
					{children}
				</TooltipContent>
			)}
		</Tooltip>
	);
}
