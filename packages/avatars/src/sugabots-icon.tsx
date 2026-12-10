import { cn } from "cn";
import type { ComponentProps } from "react";

/** The grid `@nitric/suga-icons` draws on, so the icon sits among its icons. */
const ICON_SIZE = 16;
/** Whole pixels at the size the icon is drawn for, so the dots' edges stay sharp. */
const DOT_SIZE = 4;
const DOT_GAP = 2;
const DOTS_INSET = (ICON_SIZE - DOT_SIZE * 2 - DOT_GAP) / 2;
const DOT_CENTRES = [0, 1].map((cell) => DOTS_INSET + cell * (DOT_SIZE + DOT_GAP) + DOT_SIZE / 2);

/**
 * The Sugabots mark as an icon, in one colour: its four dots, without the tile
 * around them, which at line size reads as a button. Drawn in `currentColor`
 * and shown at `ICON_SIZE` pixels unless a class sizes it, as the icons of
 * `@nitric/suga-icons` are. Hidden from screen readers, as `SugabotsMark` is.
 */
export function SugabotsIcon({ className, ...props }: ComponentProps<"svg">) {
	return (
		<svg
			width={ICON_SIZE}
			height={ICON_SIZE}
			viewBox={`0 0 ${ICON_SIZE} ${ICON_SIZE}`}
			fill="currentColor"
			aria-hidden
			className={cn("shrink-0", className)}
			{...props}
		>
			{DOT_CENTRES.flatMap((cy) =>
				DOT_CENTRES.map((cx) => <circle key={`${cx},${cy}`} cx={cx} cy={cy} r={DOT_SIZE / 2} />),
			)}
		</svg>
	);
}
