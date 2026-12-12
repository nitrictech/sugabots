import { cn } from "cn";
import { ChevronLeft, X } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import type { ContentProps } from "./content.ts";
import { DialogContent, DialogTitle } from "./dialog.tsx";

const RADII = {
	/** As every other dialog. */
	xl: "rounded-xl",
	/** For a dialog whose `DialogChoices` meet its foot. */
	"3xl": "rounded-3xl",
};

/** The visible part of the screen, above the on-screen keyboard, with square corners. */
const FILLS_PHONE =
	"max-md:inset-0 max-md:h-visible max-md:max-h-none max-md:max-w-none max-md:translate-x-0 max-md:translate-y-0 max-md:rounded-none";

/**
 * Use inside Dialog when the header or actions need to reach the edges. For a standard
 * padded dialog use DialogContent. For a form use DialogForm.
 *
 * Place DialogTitleBar above a scrolling DialogBody and keep DialogActions below it.
 * Put DialogBack at the start of a later step. Supply a way to close the panel.
 */
export function DialogPanel({
	fillsPhone = false,
	radius = "xl",
	className,
	...props
}: Omit<ComponentProps<typeof DialogContent>, "showCloseButton"> & {
	/** Fill the space above the phone keyboard. Give the body room to grow with max-md:flex-1. */
	fillsPhone?: boolean;
	/** Use 3xl with DialogChoices to match the outer buttons' corners. */
	radius?: keyof typeof RADII;
}) {
	return (
		<DialogContent
			{...props}
			showCloseButton={false}
			className={cn(
				"gap-0 overflow-hidden p-0",
				RADII[radius],
				fillsPhone && FILLS_PHONE,
				className,
			)}
		/>
	);
}

/** Center the title between optional controls and clear the phone's status bar. */
export function DialogTitleBar({
	title,
	start,
	end,
}: {
	title: string;
	start?: ReactNode;
	end?: ReactNode;
}) {
	return (
		<header className="grid grid-cols-centered items-center gap-3 px-4 pt-4 pb-3 max-md:pt-safe-or-4">
			{/* `flex`: an inline span would set Back on a line of text, taller than the title, so the bar would grow with it. */}
			<span className="flex justify-self-start">{start}</span>
			<DialogTitle className="text-center font-semibold text-sm text-foreground max-md:text-base">
				{title}
			</DialogTitle>
			<span className="flex justify-self-end">{end}</span>
		</header>
	);
}

/** Return to the previous step. On phones the visible chevron keeps its accessible name. */
export function DialogBack({
	onClick,
	disabled = false,
}: {
	onClick: () => void;
	disabled?: boolean;
}) {
	return (
		<button
			type="button"
			disabled={disabled}
			onClick={onClick}
			className="focus-ring inline-flex items-center gap-0.5 rounded-md text-left text-sm text-primary disabled:text-muted-foreground max-md:glass max-md:size-11 max-md:justify-center max-md:rounded-full max-md:text-foreground max-md:active:bg-foreground/10"
		>
			<ChevronLeft aria-hidden size={16} strokeWidth={2.4} className="max-md:size-6" />
			<span className="max-md:sr-only">Back</span>
		</button>
	);
}

/** Use <DialogClose render={<DialogPhoneClose />} /> at the start of a full-screen phone dialog. */
export function DialogPhoneClose({
	className,
	...props
}: Omit<ComponentProps<"button">, "children">) {
	return (
		<button
			type="button"
			aria-label="Close"
			{...props}
			className={cn(
				"focus-ring glass flex h-11 min-w-11 shrink-0 items-center justify-center rounded-full text-foreground transition-colors active:bg-foreground/10 disabled:opacity-50 md:hidden",
				className,
			)}
		>
			<X aria-hidden size={20} strokeWidth={2.25} />
		</button>
	);
}

/** Put content that may grow here so it can scroll without moving the title or actions. */
export function DialogBody({ className, ...props }: ContentProps) {
	return (
		<div
			{...props}
			// `min-h-0`: a flex item is otherwise at least as tall as its content, so a long body would make
			// the panel taller than the screen instead of scrolling inside it.
			className={cn(
				"flex min-h-0 flex-col overflow-x-hidden overflow-y-auto px-4 pt-1 pb-5",
				className,
			)}
		/>
	);
}

/** Align actions to the end on wide screens and share the available width on phones. */
export function DialogActions({ className, ...props }: ContentProps) {
	return (
		<footer
			{...props}
			className={cn(
				"flex justify-end gap-2 px-4 pb-4 max-md:mt-auto max-md:pt-3 max-md:pb-safe-or-4 max-md:*:h-11 max-md:*:flex-1 max-md:*:text-sm",
				className,
			)}
		/>
	);
}
