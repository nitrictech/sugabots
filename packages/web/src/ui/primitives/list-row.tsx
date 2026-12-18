import { useRender } from "@base-ui/react/use-render";
import { cn } from "cn";
import { ChevronDown } from "lucide-react";
import type { ComponentProps, MouseEventHandler, ReactElement, ReactNode } from "react";
import { DropdownMenuTrigger } from "./dropdown-menu.tsx";
import { Input } from "./input.tsx";

// Rows share one outer border. Item wraps each entry in a separate box.
const row = "flex min-h-14 items-center gap-3.5 border-b border-border px-4 last:border-b-0";
// The first and last rows share the card's rounded corners. Keep the ring inside them.
const interactive =
	"cursor-pointer transition-colors hover:bg-muted/50 active:bg-accent focus-visible:outline-hidden focus-visible:inset-ring-3 focus-visible:inset-ring-ring/50 first:focus-visible:rounded-t-xl last:focus-visible:rounded-b-xl";

/** Pass an empty link or trigger to render, or let the row own the button. */
export type RowAction =
	| { render: ReactElement; onClick?: never; "aria-pressed"?: never }
	| { render?: never; onClick?: MouseEventHandler<HTMLButtonElement>; "aria-pressed"?: boolean };

/**
 * One entry in a bordered list. Pass a link for navigation or an action for a button.
 * Set aria-pressed on each choice. The current choice stays focusable without an action.
 * Leave the row passive when it contains an independent control like a switch.
 * Use Item for stand-alone content.
 */
export function ListRow({
	render,
	onClick,
	"aria-pressed": pressed,
	variant = "default",
	className,
	children,
}: {
	children: ReactNode;
	className?: string;
} & (
	| ({ variant?: "default" } & RowAction)
	| { variant: "field" | "message"; render?: never; onClick?: never; "aria-pressed"?: never }
)) {
	const button = onClick !== undefined || pressed !== undefined;
	return useRender({
		render,
		defaultTagName: button ? "button" : "div",
		props: {
			...((button || render?.type === "button") && { type: "button" as const }),
			"aria-pressed": pressed,
			onClick,
			className: cn(
				variant === "message" ? "border-border border-b px-4 py-3 last:border-b-0" : row,
				variant === "field" && "py-2.5",
				variant === "default" && "w-full min-w-0 py-3 text-left",
				(render || button) && interactive,
				button && !onClick && "cursor-default",
				className,
			),
			children,
		},
	});
}

/** A field and its current value open one menu, with a single focus stop. */
export function RowMenuTrigger({
	children,
	disabled,
	label,
}: {
	children: ReactNode;
	disabled?: boolean;
	label: string;
}) {
	return (
		<DropdownMenuTrigger
			disabled={disabled}
			aria-label={label}
			className={cn(
				row,
				"group w-full py-2.5 text-left text-sm text-foreground",
				interactive,
				"disabled:cursor-default",
			)}
		>
			{children}
			<ChevronDown
				aria-hidden
				size={15}
				strokeWidth={2.4}
				className="shrink-0 text-muted-foreground transition-transform group-data-popup-open:rotate-180"
			/>
		</DropdownMenuTrigger>
	);
}

/** An input in the space left by its label. Reserve monospace for keys and addresses. */
export function RowInput({
	mono,
	...props
}: Omit<ComponentProps<typeof Input>, "className"> & { mono?: boolean }) {
	return <Input {...props} className={cn("flex-1", mono && "font-mono")} />;
}

const labelText = "text-sm text-foreground max-lg:text-base";

/** A row's main text, sized for a phone at narrow widths. */
export function RowTitle({ children, className }: { children: ReactNode; className?: string }) {
	return <span className={cn(labelText, className)}>{children}</span>;
}

/** Name the adjacent input. Use RowTitle inside a named trigger. */
export function RowFieldLabel({ htmlFor, children }: { htmlFor: string; children: ReactNode }) {
	return (
		<label htmlFor={htmlFor} className={cn("min-w-24 shrink-0 whitespace-nowrap", labelText)}>
			{children}
		</label>
	);
}

/** Short secondary information at the end of a row. */
export function RowValue({ children }: { children: ReactNode }) {
	return (
		<span className="shrink-0 whitespace-nowrap text-xs text-muted-foreground max-lg:text-sm">
			{children}
		</span>
	);
}

/** The selection mark is decorative. The radio or button exposes its state. */
export function RadioMark({ checked }: { checked: boolean }) {
	return (
		<span
			aria-hidden
			className={cn(
				"grid size-4 shrink-0 place-items-center rounded-full border",
				checked ? "border-foreground" : "border-border",
			)}
		>
			{checked && <span className="size-2 rounded-full bg-foreground" />}
		</span>
	);
}

/** The whole row labels a native radio so it supports arrow keys and a large pointer target. */
export function RadioRow({
	name,
	value,
	checked,
	onChange,
	children,
}: {
	name: string;
	value: string;
	checked: boolean;
	onChange: () => void;
	children: ReactNode;
}) {
	return (
		<label
			className={cn(
				row,
				"cursor-pointer py-3 transition-colors hover:bg-muted/50 active:bg-accent has-focus-visible:inset-ring-3 has-focus-visible:inset-ring-ring/50 first:has-focus-visible:rounded-t-xl last:has-focus-visible:rounded-b-xl has-disabled:cursor-default",
			)}
		>
			<input
				type="radio"
				name={name}
				value={value}
				checked={checked}
				onChange={onChange}
				className="sr-only"
			/>
			{children}
			<RadioMark checked={checked} />
		</label>
	);
}

const iconSizes = {
	default: "size-7 rounded-sm border text-xs",
	lg: "size-9 rounded-lg border text-xs",
	xl: "size-11 rounded-xl bg-secondary text-sm",
};

/** A decorative icon or initial. Use xl beside a heading, where the icon stands on its own. */
export function RowIcon({
	children,
	size = "default",
	className,
}: {
	children: ReactNode;
	size?: keyof typeof iconSizes;
	className?: string;
}) {
	return (
		<span
			aria-hidden
			className={cn(
				"grid shrink-0 place-items-center font-semibold text-foreground",
				iconSizes[size],
				className,
			)}
		>
			{children}
		</span>
	);
}
