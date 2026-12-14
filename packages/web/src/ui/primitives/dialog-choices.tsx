import { cn } from "cn";
import type { ComponentProps, ReactNode } from "react";
import { DialogDescription, DialogTitle } from "./dialog.tsx";
import { Stack } from "./layout.tsx";

/** Explain the consequence below the title. Use children for feedback such as a failed attempt. */
export function DialogChoiceHeader({
	title,
	description,
	children,
}: {
	title: string;
	description: ReactNode;
	children?: ReactNode;
}) {
	return (
		<Stack
			gap={2}
			align="center"
			className="mx-5 mt-6 mb-4 overflow-y-auto wrap-anywhere text-center"
		>
			<DialogTitle className="text-sm">{title}</DialogTitle>
			<DialogDescription className="text-pretty text-xs leading-normal">
				{description}
			</DialogDescription>
			{children}
		</Stack>
	);
}

/** Place the choices side by side below the question. */
export function DialogChoices({ children }: { children: ReactNode }) {
	return <div className="flex shrink-0 border-border border-t">{children}</div>;
}

const TONES = {
	default: "font-medium text-foreground",
	/** The action that can't be undone, such as Delete. */
	destructive: "font-semibold text-destructive",
};

/**
 * Use for a single question with equally sized actions. Prefer DeleteDialog for destructive
 * confirmation and DialogForm for input. In a DialogPanel with layout="choices", follow
 * DialogChoiceHeader with DialogChoices. Give Cancel initial focus and name the other
 * action with a verb. Reserve the destructive tone for an action the member can't undo.
 */
export function DialogChoice({
	tone = "default",
	className,
	...props
}: ComponentProps<"button"> & { tone?: keyof typeof TONES }) {
	return (
		<button
			type="button"
			{...props}
			className={cn(
				"min-w-0 flex-1 wrap-anywhere border-border p-3 text-sm transition-colors not-last:border-r first:rounded-bl-3xl last:rounded-br-3xl hover:bg-secondary focus-visible:outline-hidden focus-visible:inset-ring-3 focus-visible:inset-ring-ring/50 disabled:cursor-default disabled:opacity-50",
				TONES[tone],
				className,
			)}
		/>
	);
}
