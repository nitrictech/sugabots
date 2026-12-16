import { cn } from "cn";
import type { ComponentProps, ReactNode } from "react";
import type { ContentProps } from "./content.ts";
import { DialogContent, DialogTitle } from "./dialog.tsx";
import { keepFocusedFieldInView } from "./phone-fields.ts";

const widths = {
	compact: "md:max-w-sm",
	default: "md:max-w-md",
	wide: "md:max-w-2xl",
};

/**
 * For a form, place DialogTitleBar above the scrolling DialogBody and DialogActions
 * below it. The form fills the visible area above the keyboard on phones.
 * For a short question, use the choices layout with DialogChoiceHeader and DialogChoices.
 * Use DialogContent for a standard padded dialog.
 */
export function DialogPanel({
	layout = "form",
	width = "default",
	...props
}: Omit<ComponentProps<typeof DialogContent>, "className" | "showCloseButton"> &
	({ layout?: "form"; width?: keyof typeof widths } | { layout: "choices"; width?: never })) {
	return (
		<DialogContent
			{...props}
			showCloseButton={false}
			className={cn(
				"flex max-h-dialog flex-col gap-0 overflow-hidden p-0 md:top-visible-center",
				layout === "choices"
					? "rounded-3xl sm:max-w-96"
					: [
							"mt-(--visible-top) max-w-none transition-none sm:max-w-none max-md:inset-0 max-md:h-visible max-md:max-h-none max-md:translate-x-0 max-md:translate-y-0 max-md:rounded-none max-md:@container-size/dialog",
							widths[width],
						],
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
		<header
			className={cn(
				"grid grid-cols-centered items-center gap-3 px-4 pt-(--dialog-padding) pb-(--dialog-title-gap) max-md:pt-safe-or-4",
				"short-dialog:pt-safe-or-1 short-dialog:pb-1 single-line-dialog:pt-safe single-line-dialog:pb-0",
			)}
		>
			{/* `flex`: an inline span would set Back on a line of text, taller than the title, so the bar would grow with it. */}
			<span className="flex justify-self-start">{start}</span>
			<DialogTitle className="min-w-0 wrap-anywhere text-center font-semibold text-sm text-foreground max-md:text-base">
				{title}
			</DialogTitle>
			<span className="flex justify-self-end">{end}</span>
		</header>
	);
}

/** Put content that may grow here so it can scroll without moving the title or actions. */
export function DialogBody({ className, ...props }: ContentProps) {
	return (
		<div
			{...props}
			ref={keepFocusedFieldInView}
			// `min-h-0`: a flex item is otherwise at least as tall as its content, so a long body would make
			// the panel taller than the screen instead of scrolling inside it.
			className={cn(
				"flex min-h-0 flex-col overflow-x-hidden overflow-y-auto px-4 pt-1 pb-5 md:scroll-py-1 max-md:flex-1",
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
				"flex justify-end gap-2 px-4 pb-(--dialog-padding) max-md:mt-auto max-md:pt-3 max-md:pb-safe-or-4 max-md:*:h-11 max-md:*:flex-1 max-md:*:text-sm",
				"short-dialog:pt-1 short-dialog:pb-safe-or-3 single-line-dialog:pt-0 single-line-dialog:pb-safe single-line-dialog:*:h-9",
				className,
			)}
		/>
	);
}
