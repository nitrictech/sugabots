import { useRender } from "@base-ui/react/use-render";
import { cn } from "cn";
import { ChevronLeft, Plus } from "lucide-react";
import type { ReactElement, ReactNode } from "react";

export interface BackTarget {
	label: string;
	render: ReactElement;
}

/**
 * Use a link to return to a parent page, or onClick to go back a step within one page.
 * Keep routing and browser history in the screen. The label stays accessible on phones.
 */
export function PageBackLink({
	label,
	compact,
	render,
	onClick,
}: { label: string; compact?: boolean } & (
	| { render: ReactElement; onClick?: never }
	| { render?: never; onClick: () => void }
)) {
	return useRender({
		render,
		defaultTagName: "button",
		props: {
			...(render ? {} : { type: "button" as const, onClick }),
			className: cn(
				"focus-ring inline-flex items-center rounded-md font-medium text-sm text-primary",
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
	render,
}: {
	children: ReactNode;
	onClick?: () => void;
	disabled?: boolean;
	/** For an action that opens a menu, supply its DropdownMenuTrigger. */
	render?: useRender.RenderProp;
}) {
	return useRender({
		render,
		defaultTagName: "button",
		props: {
			...(!render && { type: "button" as const }),
			onClick,
			disabled,
			className: cn(
				"focus-ring flex h-8 items-center gap-1.5 whitespace-nowrap rounded-lg border border-border pr-3 pl-2.5 font-medium text-xs text-foreground transition-colors hover:border-ring hover:bg-accent disabled:cursor-default disabled:opacity-50",
				"max-md:glass max-md:size-11 max-md:justify-center max-md:rounded-full max-md:border-0 max-md:p-0 max-md:active:bg-foreground/10",
			),
			children: (
				<>
					<Plus aria-hidden size={14} strokeWidth={2} className="max-md:size-6" />
					<span className="max-md:sr-only">{children}</span>
				</>
			),
		},
	});
}
