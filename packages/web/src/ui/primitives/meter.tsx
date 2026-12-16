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
 * Set `tone` to change the fill color as capacity runs low.
 * To mark thresholds, position `children` absolutely on the track.
 */
function Meter({
	className,
	tone = "default",
	children,
	...props
}: MeterPrimitive.Root.Props & {
	/** Use warning as capacity runs low and destructive once running out makes things fail. */
	tone?: keyof typeof tones;
}) {
	return (
		<MeterPrimitive.Root data-slot="meter" className={className} {...props}>
			<MeterPrimitive.Track
				data-slot="meter-track"
				className="relative block h-1 w-full rounded-full bg-muted"
			>
				<MeterPrimitive.Indicator
					data-slot="meter-indicator"
					className={cn("block h-full rounded-full transition-all", tones[tone])}
				/>
				{children}
			</MeterPrimitive.Track>
		</MeterPrimitive.Root>
	);
}

export { Meter };
