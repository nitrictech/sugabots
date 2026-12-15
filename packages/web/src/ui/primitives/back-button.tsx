import { ChevronLeft20 } from "@nitric/suga-icons";
import { cn } from "cn";

/** The round Back's look, for the link or button that is one. */
export const BACK_BUTTON =
	"focus-ring glass flex h-11 min-w-11 shrink-0 items-center justify-center gap-1.5 rounded-full text-foreground transition-colors active:bg-foreground/10";

/** The round Back's chevron. */
export function BackChevron() {
	return <ChevronLeft20 aria-hidden />;
}

/** The round Back as a button, for a Back that is an action rather than a link. `className` hides it where it isn't wanted. */
export function BackButton({ onClick, className }: { onClick: () => void; className?: string }) {
	return (
		<button
			type="button"
			aria-label="Back"
			onClick={onClick}
			className={cn(BACK_BUTTON, className)}
		>
			<BackChevron />
		</button>
	);
}
