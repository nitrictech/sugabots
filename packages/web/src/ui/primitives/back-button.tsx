import { cn } from "cn";
import { ChevronLeft } from "lucide-react";

/*
 * A phone's one Back: a round glass button at the top left of every page,
 * 44px as a phone's own are. A Back that is a text link on a wider screen,
 * as settings' are, becomes this on a phone with `BACK_ON_PHONE`, its label
 * kept for a screen reader in `BACK_LABEL_ON_PHONE`.
 */

/** The round Back's look, for the link or button that is one. */
export const BACK_BUTTON =
	"focus-ring glass flex h-11 min-w-11 shrink-0 items-center justify-center gap-1.5 rounded-full text-foreground transition-colors active:bg-foreground/10";

/** Merged over a text Back link, so a phone draws it as the round Back. */
export const BACK_ON_PHONE =
	"max-md:glass max-md:size-11 max-md:justify-center max-md:rounded-full max-md:text-foreground max-md:active:bg-foreground/10";

/** On a Back link's label, so a phone shows only the chevron and a screen reader still hears where it goes. */
export const BACK_LABEL_ON_PHONE = "max-md:sr-only";

/** The round Back's chevron. */
export function BackChevron() {
	return <ChevronLeft aria-hidden size={22} strokeWidth={2.25} />;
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
