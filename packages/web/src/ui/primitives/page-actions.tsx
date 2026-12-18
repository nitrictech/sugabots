import { useRender } from "@base-ui/react/use-render";
import { cn } from "cn";
import { ChevronLeft, Plus } from "lucide-react";
import type { ComponentProps, ReactElement, ReactNode } from "react";

import { Button, buttonVariants } from "./button.tsx";
import { DropdownMenuTrigger } from "./dropdown-menu.tsx";
import { FLOATING_ON_PHONE } from "./icon-button.tsx";
import { SIDE_BY_SIDE, useMediaQuery } from "./media.ts";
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
					<ChevronLeft
						aria-hidden
						size={compact ? 20 : 16}
						strokeWidth={compact ? 2.2 : 2.4}
						className="max-md:size-6"
					/>
					<span className={cn("max-md:sr-only", !compact && "min-w-0 truncate")}>{label}</span>
				</>
			),
		},
	});
}

/** On a phone, a floating plus without the outline. */
const ADD_ON_PHONE = cn(FLOATING_ON_PHONE, "max-md:border-0 max-md:p-0");

/**
 * Use the primary action for a list and outline for a group within a page.
 * On phones both use a 44px plus with an accessible name and a tooltip.
 * While pending, the spinner replaces the plus.
 * With `menu`, it opens the DropdownMenu around it. As another trigger's `render`, such as a
 * ComboboxTrigger's, it takes that trigger's props and ref.
 * Render an empty link with `render` when adding is a page of its own, so it opens in another tab
 * too: the button supplies the link's content.
 */
export function PageAddButton({
	children,
	variant: desktopVariant = "default",
	menu = false,
	pending = false,
	render,
	...props
}: { children: ReactNode; variant?: "default" | "outline" } & (
	| (Omit<
			ComponentProps<typeof Button>,
			"children" | "className" | "variant" | "size" | "render"
	  > & { menu?: boolean; render?: never; pending?: boolean })
	| { render: ReactElement; menu?: never; onClick?: never; disabled?: never; pending?: never }
)) {
	// The label is hidden below Tailwind's `md`, as `max-md:sr-only` says.
	const labelHidden = !useMediaQuery(SIDE_BY_SIDE);
	const variant = labelHidden ? "outline" : desktopVariant;
	const label = (
		<>
			{pending ? <Spinner aria-hidden /> : <Plus aria-hidden />}
			<span className="max-md:sr-only">{children}</span>
		</>
	);
	const disabled = pending || props.disabled;
	const button = (
		<Button
			type="button"
			variant={variant}
			{...props}
			aria-busy={pending || undefined}
			disabled={disabled}
			className={ADD_ON_PHONE}
		>
			{label}
		</Button>
	);
	return (
		<Tooltip disabled={!labelHidden}>
			{render ? (
				// The link itself, not Base UI's Button, which would announce it as a button.
				<TooltipTrigger
					render={render}
					className={buttonVariants({ variant, className: ADD_ON_PHONE })}
				>
					{label}
				</TooltipTrigger>
			) : (
				<TooltipTrigger
					render={menu ? <DropdownMenuTrigger disabled={disabled} render={button} /> : button}
				/>
			)}
			<TooltipContent side="bottom">{children}</TooltipContent>
		</Tooltip>
	);
}
