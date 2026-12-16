import { Meter as MeterPrimitive } from "@base-ui/react/meter";
import { cn } from "cn";

const tones = {
	default: "bg-primary",
	warning: "bg-warning",
	destructive: "bg-destructive",
};

/**
 * Shows capacity used, such as disk space on a computer. Give the meter an
 * `aria-label` so screen readers can announce what the level and range measure.
 * Use `Progress` for task completion and `Slider` for a value members can adjust.
 *
 * Pass `value` in the same units as `min` and `max` (0 and 100 by default).
 * Set `tone` to change the fill color as capacity runs low, `mark` to show a
 * threshold on the track, and `stale` while `value` is out of date.
 */
function Meter({
	className,
	tone = "default",
	stale = false,
	mark,
	min = 0,
	max = 100,
	...props
}: Omit<MeterPrimitive.Root.Props, "children"> & {
	/** Use warning as capacity runs low and destructive once running out makes things fail. */
	tone?: keyof typeof tones;
	/** Fades the meter while `value` is out of date, until it's measured again. */
	stale?: boolean;
	/** Draws a tick on the track at this value, such as a threshold, in the same units as `value`. */
	mark?: number;
}) {
	return (
		<MeterPrimitive.Root
			data-slot="meter"
			className={cn(stale && "opacity-40", className)}
			min={min}
			max={max}
			{...props}
		>
			<MeterPrimitive.Track
				data-slot="meter-track"
				className="relative block h-1 w-full rounded-full bg-muted"
			>
				<MeterPrimitive.Indicator
					data-slot="meter-indicator"
					className={cn("block h-full rounded-full transition-all", tones[tone])}
				/>
				{mark !== undefined && (
					<span
						aria-hidden
						data-slot="meter-mark"
						className="absolute -top-0.5 h-2 w-px bg-muted-foreground"
						style={{ left: `${((mark - min) / (max - min)) * 100}%` }}
					/>
				)}
			</MeterPrimitive.Track>
		</MeterPrimitive.Root>
	);
}

export { Meter };
