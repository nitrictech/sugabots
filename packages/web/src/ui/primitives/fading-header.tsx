import { cn } from "cn";
import type { ReactNode } from "react";

/**
 * Use above scrolling content. A solid header fades at its lower edge on wide
 * screens. On a phone the fade sits behind the controls, below the safe area.
 * Supply the navigation, title and actions in the order they should receive focus.
 */
export function FadingHeader({
	children,
	className,
}: {
	/** Include a heading when the header names the page. */
	children: ReactNode;
	className?: string;
}) {
	return (
		<header
			className={cn(
				"relative px-4 pb-px transition-all duration-300 ease-out",
				"md:bg-background md:after:pointer-events-none md:after:absolute md:after:inset-x-0 md:after:top-full md:after:h-4 md:after:bg-linear-to-b md:after:from-background",
				"max-md:bg-linear-to-b max-md:from-background max-md:from-80% max-md:to-transparent max-md:pt-safe-or-3 max-md:pb-2",
				className,
			)}
		>
			{children}
		</header>
	);
}
