import { cn } from "cn";
import type { ReactNode, Ref } from "react";
import { Text } from "./typography.tsx";

/**
 * Show a title inline with a breadcrumb or on 44px glass over scrolling content.
 * The title is a button only when it has an action. Supply the heading level
 * and choose which variant to show in the surrounding layout.
 */
export function HeaderTitle({
	title,
	onClick,
	label,
	ref,
	...appearance
}: {
	title: string;
	/** Without an action the title takes no tab stop. */
	onClick?: () => void;
	/** Name the action when the title alone would be ambiguous. */
	label?: string;
	/** The action button, for restoring focus when editing ends. */
	ref?: Ref<HTMLButtonElement>;
} & (
	| { variant: "inline" }
	| {
			variant: "glass";
			/** A decorative 32px mark. */
			face?: ReactNode;
			/** A single line of context below the title. */
			subtitle?: ReactNode;
	  }
)) {
	const glass = appearance.variant === "glass";
	const className = glass
		? cn(
				"glass flex h-11 min-w-0 max-w-full items-center gap-2 rounded-full pr-4",
				appearance.face ? "pl-1.5" : "pl-4",
			)
		: "block max-w-full truncate text-left";
	const content = glass ? (
		<>
			{appearance.face}
			<span className="flex min-w-0 flex-col items-start text-left leading-tight">
				<Text size="base" weight="semibold" tone="foreground" className="max-w-full truncate">
					{title}
				</Text>
				{appearance.subtitle && (
					<Text size="xs" tone="muted" className="max-w-full truncate">
						{appearance.subtitle}
					</Text>
				)}
			</span>
		</>
	) : (
		title
	);

	if (!onClick) return <span className={className}>{content}</span>;
	return (
		<button
			type="button"
			ref={ref}
			aria-label={label}
			onClick={onClick}
			className={cn(className, "focus-ring", glass ? "active:bg-foreground/10" : "rounded-md")}
		>
			{content}
		</button>
	);
}
