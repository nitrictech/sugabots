import { useRender } from "@base-ui/react/use-render";
import { cn } from "cn";
import { ChevronDown } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { DropdownMenuTrigger } from "./dropdown-menu.tsx";
import { Input } from "./input.tsx";

// Rows share one outer border. Item wraps each entry in a separate box.
const row = "flex min-h-14 items-center gap-3.5 border-b border-border px-4 last:border-b-0";
const interactive =
	"focus-ring cursor-pointer transition-colors hover:bg-muted/50 active:bg-accent";

/**
 * One entry in a bordered list. Pass a link for navigation or an action for a button.
 * Leave the row passive when it contains an independent control like a switch.
 * Use Item for stand-alone content.
 */
export function ListRow({
	render,
	onClick,
	variant = "default",
	className,
	children,
}: {
	children: ReactNode;
	className?: string;
} & (
	| { variant?: "default"; render?: useRender.RenderProp; onClick?: () => void }
	| { variant: "footer"; render?: never; onClick: () => void }
	| { variant: "field" | "message"; render?: never; onClick?: never }
)) {
	return useRender({
		render,
		defaultTagName: onClick ? "button" : "div",
		props: {
			...(onClick && !render && { type: "button" as const }),
			onClick,
			className: cn(
				variant === "message" ? "border-border border-b px-4 py-3 last:border-b-0" : row,
				variant === "field" && "py-2.5",
				variant === "default" && "w-full min-w-0 py-3 text-left",
				// A footer can follow custom content with no divider of its own.
				variant === "footer" && "w-full border-t py-3 text-left first:border-t-0",
				(render || onClick) && interactive,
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
				"group focus-ring w-full cursor-pointer py-2.5 text-left text-sm text-foreground transition-colors hover:bg-muted/50",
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

/** Use htmlFor to associate the name with its control. Omit it inside a named trigger. */
export function RowFieldLabel({ htmlFor, children }: { htmlFor?: string; children: ReactNode }) {
	const label = cn("min-w-24 shrink-0 whitespace-nowrap", labelText);
	return htmlFor ? (
		<label htmlFor={htmlFor} className={label}>
			{children}
		</label>
	) : (
		<span className={label}>{children}</span>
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

/** An action at the end of a passive row. Name the full action when its visible text is short. */
export function RowButton({
	children,
	onClick,
	disabled,
	...props
}: { children: ReactNode; onClick: () => void; disabled?: boolean } & (
	| { variant?: "outline"; "aria-label"?: string }
	| { variant: "destructive"; "aria-label": string }
)) {
	return (
		<button
			type="button"
			onClick={onClick}
			disabled={disabled}
			aria-label={props["aria-label"]}
			className={cn(
				"focus-ring h-8 shrink-0 whitespace-nowrap rounded-lg px-3 text-xs transition-colors disabled:opacity-50",
				props.variant === "destructive"
					? "-mr-1.5 font-medium text-destructive hover:bg-destructive/10 disabled:cursor-not-allowed"
					: "border border-border text-foreground hover:bg-accent active:bg-accent disabled:cursor-default",
			)}
		>
			{children}
		</button>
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
				"cursor-pointer py-3 transition-colors hover:bg-muted/50 active:bg-accent has-focus-visible:ring-3 has-focus-visible:ring-ring/50 has-disabled:cursor-default",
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
