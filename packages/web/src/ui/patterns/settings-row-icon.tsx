import { cn } from "cn";
import type { ReactNode } from "react";

/** A 28px square that stands for what a row is about: an app's letters, an icon. */
export function SettingsRowIcon({
	children,
	className,
}: {
	children: ReactNode;
	className?: string;
}) {
	return (
		<span
			aria-hidden
			className={cn(
				"grid size-7 shrink-0 place-items-center rounded-sm border border-border-strong font-semibold text-soft-foreground text-xs",
				className,
			)}
		>
			{children}
		</span>
	);
}
