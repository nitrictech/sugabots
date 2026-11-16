import { useRender } from "@base-ui/react/use-render";
import { ChevronLeft, ChevronLeft20, Plus, Plus20 } from "@nitric/suga-icons";
import { cn } from "cn";
import type { ReactElement, ReactNode } from "react";

import { Button } from "./button.tsx";
import { DropdownMenuTrigger } from "./dropdown-menu.tsx";
import { FLOATING_ON_PHONE } from "./icon-button.tsx";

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

/** Add an item beside a page title. On a phone the same action is a 44px plus with a spoken name. */
export function PageAddButton({
	children,
	onClick,
	disabled,
	menu,
}: { children: ReactNode; disabled?: boolean } & (
	| { menu: true; onClick?: never }
	| { menu?: false; onClick: () => void }
)) {
	const button = (
		<Button
			type="button"
			variant="outline"
			disabled={disabled}
			onClick={onClick}
			className={cn(FLOATING_ON_PHONE, "max-md:border-0 max-md:p-0")}
		>
			<Plus className="max-md:hidden" />
			<Plus20 className="md:hidden" />
			<span className="max-md:sr-only">{children}</span>
		</Button>
	);
	return menu ? <DropdownMenuTrigger disabled={disabled} render={button} /> : button;
}
