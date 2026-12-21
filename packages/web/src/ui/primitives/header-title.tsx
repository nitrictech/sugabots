import { cn } from "cn";
import type { ComponentProps, ReactNode, Ref } from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "./tooltip.tsx";
import { Text } from "./typography.tsx";

type DisplayTitle = {
	title: string;
	ref?: Ref<HTMLButtonElement>;
	/** Name the action when the title alone would be ambiguous. */
	label?: string;
	/** A short action hint on hover and keyboard focus. */
	tooltip?: string;
	/** Without an action the title takes no tab stop. */
	onClick?: () => void;
} & (
	| { variant: "inline" }
	| {
			variant: "glass";
			/** A decorative 32px mark. */
			face?: ReactNode;
			/** A single line of context below the title. */
			subtitle?: ReactNode;
	  }
);

type EditingTitle = { variant: "editing" } & Omit<
	ComponentProps<"input">,
	"children" | "className" | "type"
>;

const INLINE_TITLE = "block max-w-full text-left";
// Extend the hit area around the text without moving it as the title becomes editable.
const INLINE_CONTROL = cn(
	INLINE_TITLE,
	"focus-ring -mx-1 -my-0.5 box-content rounded-md px-1 py-0.5",
);

/**
 * Show a title inline with a breadcrumb or on 44px glass over scrolling content.
 * Supply the heading level in the surrounding layout. Editing keeps the inline
 * title's typography and position while the member types.
 */
export function HeaderTitle(props: DisplayTitle | EditingTitle) {
	if (props.variant === "editing") {
		const { variant, ...input } = props;
		return (
			<input
				{...input}
				type="text"
				className={cn(
					INLINE_CONTROL,
					"field-sizing-content w-auto min-w-4 bg-muted aria-invalid:ring-destructive/50",
				)}
			/>
		);
	}
	const { title, ref, label, tooltip, onClick, ...appearance } = props;
	const glass = appearance.variant === "glass";
	const className = glass
		? cn(
				"glass flex h-11 min-w-0 max-w-full items-center gap-2 rounded-full pr-4",
				appearance.face ? "pl-1.5" : "pl-4",
			)
		: INLINE_TITLE;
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
		<span className="block truncate">{title}</span>
	);

	if (!onClick) return <span className={className}>{content}</span>;
	const button = (
		<button
			ref={ref}
			type="button"
			aria-label={label}
			onClick={onClick}
			className={
				glass
					? cn(className, "focus-ring active:bg-foreground/10")
					: cn(INLINE_CONTROL, "transition-colors hover:bg-muted active:bg-accent")
			}
		>
			{content}
		</button>
	);
	if (!tooltip) return button;
	return (
		<Tooltip>
			<TooltipTrigger closeOnClick render={button} />
			<TooltipContent side="bottom">{tooltip}</TooltipContent>
		</Tooltip>
	);
}
