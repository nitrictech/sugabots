import { ContextMenu as ContextMenuPrimitive } from "@base-ui/react/context-menu";
import { Menu as MenuPrimitive } from "@base-ui/react/menu";
import { cn } from "cn";
import { Check, ChevronRight } from "lucide-react";
import type { ComponentProps } from "react";
import { Kbd } from "@/ui/kbd.tsx";
import { POPOVER_SURFACE } from "@/ui/popover.tsx";
import { SectionLabel } from "@/ui/section-label.tsx";

/*
 * A menu that floats over the page, drawn as the design draws every popover: a
 * raised panel edged in a strong hairline with a soft shadow, and rows the size
 * of a settings row's text. It opens from a trigger, or as a context menu where the
 * pointer is right-clicked, or at a place it is given; all hold the same items.
 */

/** The panel a menu is drawn as, for a select or listbox that has to be another element. */
export const MENU_POPUP = cn(
	POPOVER_SURFACE,
	"z-50 max-h-(--available-height) min-w-32 overflow-x-hidden overflow-y-auto p-1",
);

function DropdownMenu({ ...props }: MenuPrimitive.Root.Props) {
	return <MenuPrimitive.Root {...props} />;
}

function DropdownMenuTrigger({ ...props }: MenuPrimitive.Trigger.Props) {
	return <MenuPrimitive.Trigger data-slot="dropdown-menu-trigger" {...props} />;
}

function DropdownMenuContent({
	align = "start",
	alignOffset = 0,
	side = "bottom",
	sideOffset = 6,
	className,
	...props
}: MenuPrimitive.Popup.Props &
	Pick<MenuPrimitive.Positioner.Props, "align" | "alignOffset" | "side" | "sideOffset">) {
	return (
		<MenuPrimitive.Portal>
			<MenuPrimitive.Positioner
				className="isolate z-50 outline-none"
				align={align}
				alignOffset={alignOffset}
				side={side}
				sideOffset={sideOffset}
			>
				<MenuPrimitive.Popup
					data-slot="dropdown-menu-content"
					className={
						typeof className === "function"
							? (state) => cn(MENU_POPUP, className(state))
							: cn(MENU_POPUP, className)
					}
					{...props}
				/>
			</MenuPrimitive.Positioner>
		</MenuPrimitive.Portal>
	);
}

/** A menu row's look, for the options of a select or listbox. */
export const MENU_ITEM =
	"relative flex min-h-9 cursor-pointer select-none items-center gap-2.5 rounded-sm px-2.5 py-2 text-sm outline-hidden data-disabled:pointer-events-none data-highlighted:bg-chip data-disabled:text-disabled-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 group-data-[density=compact]/menu:min-h-7 group-data-[density=compact]/menu:py-1 group-data-[density=compact]/menu:text-xs";

function DropdownMenuItem({
	className,
	variant = "default",
	...props
}: MenuPrimitive.Item.Props & {
	variant?: "default" | "destructive";
}) {
	return (
		<MenuPrimitive.Item
			data-slot="dropdown-menu-item"
			data-variant={variant}
			className={cn(
				MENU_ITEM,
				"data-[variant=destructive]:not-data-disabled:text-destructive-text data-[variant=destructive]:not-data-disabled:data-highlighted:bg-destructive-hover",
				className,
			)}
			{...props}
		/>
	);
}

/** An item with a checkbox at its start, ticked while it is on, which leaves the menu open so several can be turned on. */
function DropdownMenuCheckboxItem({
	className,
	children,
	...props
}: MenuPrimitive.CheckboxItem.Props) {
	return (
		<MenuPrimitive.CheckboxItem
			data-slot="dropdown-menu-checkbox-item"
			className={cn(MENU_ITEM, "group/checkbox", className)}
			{...props}
		>
			<span
				aria-hidden
				className="grid size-3.5 shrink-0 place-items-center rounded border border-disabled-foreground text-primary-foreground transition-colors group-data-checked/checkbox:border-primary group-data-checked/checkbox:bg-primary"
			>
				<MenuPrimitive.CheckboxItemIndicator className="flex">
					<Check className="size-2.5" strokeWidth={3.5} />
				</MenuPrimitive.CheckboxItemIndicator>
			</span>
			{children}
		</MenuPrimitive.CheckboxItem>
	);
}

/** A set of items of which one is chosen, such as a setting's values. */
function DropdownMenuRadioGroup({ ...props }: MenuPrimitive.RadioGroup.Props) {
	return <MenuPrimitive.RadioGroup data-slot="dropdown-menu-radio-group" {...props} />;
}

/** Where a group's `SectionLabel` sits in a menu, for the groups of a select or listbox too. */
export const MENU_GROUP_LABEL = "px-2.5 pt-2 pb-1";

/** A quiet heading over the items of the group or radio group it is in, such as a setting's name over its values. */
function DropdownMenuGroupLabel({ className, children, ...props }: MenuPrimitive.GroupLabel.Props) {
	return (
		<SectionLabel
			render={<MenuPrimitive.GroupLabel data-slot="dropdown-menu-group-label" {...props} />}
			className={cn(MENU_GROUP_LABEL, className)}
		>
			{children}
		</SectionLabel>
	);
}

/** One of a radio group's items, ticked at its end while it is the chosen one. */
function DropdownMenuRadioItem({ className, children, ...props }: MenuPrimitive.RadioItem.Props) {
	return (
		<MenuPrimitive.RadioItem
			data-slot="dropdown-menu-radio-item"
			className={cn(MENU_ITEM, "pr-8", className)}
			{...props}
		>
			{children}
			<MenuPrimitive.RadioItemIndicator className="absolute right-2.5 text-link">
				<Check aria-hidden />
			</MenuPrimitive.RadioItemIndicator>
		</MenuPrimitive.RadioItem>
	);
}

function DropdownMenuSeparator({ className, ...props }: MenuPrimitive.Separator.Props) {
	return (
		<MenuPrimitive.Separator
			data-slot="dropdown-menu-separator"
			className={cn(
				"-mx-1 my-1 h-px bg-border group-data-[density=compact]/menu:my-0.5",
				className,
			)}
			{...props}
		/>
	);
}

/** The keys that do what an item does, at the item's end, such as Ctrl+C beside Copy. */
function DropdownMenuShortcut({ className, ...props }: ComponentProps<typeof Kbd>) {
	return (
		<Kbd
			data-slot="dropdown-menu-shortcut"
			className={cn(
				"ml-auto group-data-[density=compact]/menu:px-1 group-data-[density=compact]/menu:py-px",
				className,
			)}
			{...props}
		/>
	);
}

/**
 * An item that opens another menu beside it, such as a workspace's own
 * actions, on hover or when chosen. Its menu is a `DropdownMenuContent`
 * inside the same `DropdownMenuSub`.
 */
function DropdownMenuSub({ ...props }: MenuPrimitive.SubmenuRoot.Props) {
	return <MenuPrimitive.SubmenuRoot {...props} />;
}

/** The item that opens a submenu, with a chevron at its end, lit while its menu is open. */
function DropdownMenuSubTrigger({
	className,
	children,
	...props
}: MenuPrimitive.SubmenuTrigger.Props) {
	return (
		<MenuPrimitive.SubmenuTrigger
			data-slot="dropdown-menu-sub-trigger"
			className={cn(MENU_ITEM, "data-popup-open:bg-chip", className)}
			{...props}
		>
			{children}
			<ChevronRight aria-hidden className="ml-auto text-subtle-foreground" />
		</MenuPrimitive.SubmenuTrigger>
	);
}

function ContextMenu({ ...props }: ContextMenuPrimitive.Root.Props) {
	return <ContextMenuPrimitive.Root {...props} />;
}

/** The area that opens the menu when right-clicked, or long-pressed on a touch screen. */
function ContextMenuTrigger({ ...props }: ContextMenuPrimitive.Trigger.Props) {
	return <ContextMenuPrimitive.Trigger data-slot="context-menu-trigger" {...props} />;
}

/**
 * The context menu's items, at the pointer that opened it, or at `anchor`, an
 * element or a place in the window, for a menu opened another way, as from
 * the keyboard. With `density` set to `compact`, its rows are shorter and
 * their text smaller, for a menu opened over work in progress, which it
 * should cover little of.
 */
function ContextMenuContent({
	anchor,
	density = "default",
	className,
	...props
}: ContextMenuPrimitive.Popup.Props &
	Pick<ContextMenuPrimitive.Positioner.Props, "anchor"> & {
		density?: "default" | "compact";
	}) {
	return (
		<ContextMenuPrimitive.Portal>
			<ContextMenuPrimitive.Positioner anchor={anchor} className="isolate z-50 outline-none">
				<ContextMenuPrimitive.Popup
					data-slot="context-menu-content"
					data-density={density}
					// Its items, separators and shortcuts take their compact sizes from this group's `data-density`.
					className={
						typeof className === "function"
							? (state) => cn(MENU_POPUP, "group/menu", className(state))
							: cn(MENU_POPUP, "group/menu", className)
					}
					{...props}
				/>
			</ContextMenuPrimitive.Positioner>
		</ContextMenuPrimitive.Portal>
	);
}

export {
	ContextMenu,
	ContextMenuContent,
	ContextMenuTrigger,
	DropdownMenu,
	DropdownMenuCheckboxItem,
	DropdownMenuContent,
	DropdownMenuGroupLabel,
	DropdownMenuItem,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuSeparator,
	DropdownMenuShortcut,
	DropdownMenuSub,
	DropdownMenuSubTrigger,
	DropdownMenuTrigger,
};
