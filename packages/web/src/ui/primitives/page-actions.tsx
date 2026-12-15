import { useRender } from "@base-ui/react/use-render";
import { ChevronLeft, ChevronLeft20, Plus, Plus20 } from "@nitric/suga-icons";
import { cn } from "cn";
import type { ComponentProps, ReactElement, ReactNode } from "react";

import { Button, buttonVariants } from "./button.tsx";
import { DropdownMenuTrigger } from "./dropdown-menu.tsx";
import { FLOATING_ON_PHONE } from "./icon-button.tsx";
import { SIDE_BY_SIDE, useMediaQuery } from "./media.ts";
import { Tooltip, TooltipContent, TooltipTrigger } from "./tooltip.tsx";

/**
 * Use a link to return to a parent page, or onClick to go back a step within one page.
 * Keep routing and browser history in the screen. The label stays accessible on phones.
 */
export function PageBackLink({
	label,
	compact,
	render,
	onClick,
	disabled,
}: { label: string; compact?: boolean } & (
	| { render: ReactElement; onClick?: never; disabled?: never }
	| { render?: never; onClick: () => void; disabled?: boolean }
)) {
	return useRender({
		render,
		defaultTagName: "button",
		props: {
			...((!render || render.type === "button") && { type: "button" as const }),
			...(!render && { onClick, disabled }),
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

/** A sticky navigation bar. At phone widths its controls float below the safe area. */
export function PageBackBar({
	children,
	compact,
	className,
	...props
}: {
	children: ReactNode;
	compact?: boolean;
	className?: string;
	"data-page-back"?: string;
}) {
	return (
		<div
			{...props}
			className={cn(
				"sticky top-0 z-10 flex items-center bg-background/90 backdrop-blur max-md:bg-transparent max-md:pt-safe-or-3 max-md:pb-2 max-md:backdrop-blur-none",
				compact
					? "h-12 px-2.5 max-md:h-auto max-md:px-4"
					: "shrink-0 px-4 pt-5 pb-3 lg:pt-2 lg:pb-0",
				className,
			)}
		>
			{children}
		</div>
	);
}

/** On a phone, a floating plus without the outline. */
const ADD_ON_PHONE = cn(FLOATING_ON_PHONE, "max-md:border-0 max-md:p-0");

/**
 * Add an item beside a page title. On a phone the same action is a 44px plus with a spoken name,
 * and a tooltip, as an icon button has.
 * With `menu`, it opens the DropdownMenu around it. As another trigger's `render`, such as a
 * ComboboxTrigger's, it takes that trigger's props and ref.
 * Render an empty link with `render` when adding is a page of its own, so it opens in another tab
 * too: the button supplies the link's content.
 */
export function PageAddButton({
	children,
	menu = false,
	render,
	...props
}: { children: ReactNode } & (
	| (Omit<
			ComponentProps<typeof Button>,
			"children" | "className" | "variant" | "size" | "render"
	  > & { menu?: boolean; render?: never })
	| { render: ReactElement; menu?: never; onClick?: never; disabled?: never }
)) {
	// The label is hidden below Tailwind's `md`, as `max-md:sr-only` says.
	const labelHidden = !useMediaQuery(SIDE_BY_SIDE);
	const label = (
		<>
			<Plus className="max-md:hidden" />
			<Plus20 className="md:hidden" />
			<span className="max-md:sr-only">{children}</span>
		</>
	);
	const button = (
		<Button type="button" variant="outline" {...props} className={ADD_ON_PHONE}>
			{label}
		</Button>
	);
	return (
		<Tooltip disabled={!labelHidden}>
			{render ? (
				// The link itself, not Base UI's Button, which would announce it as a button.
				<TooltipTrigger
					render={render}
					className={buttonVariants({ variant: "outline", className: ADD_ON_PHONE })}
				>
					{label}
				</TooltipTrigger>
			) : (
				<TooltipTrigger
					render={menu ? <DropdownMenuTrigger disabled={props.disabled} render={button} /> : button}
				/>
			)}
			<TooltipContent side="bottom">{children}</TooltipContent>
		</Tooltip>
	);
}
