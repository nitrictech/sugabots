import { Meter as MeterPrimitive } from "@base-ui/react/meter";
import { cn } from "cn";

/**
 * Shows capacity used, such as disk space on a computer. Give the meter an
 * `aria-label` so screen readers can announce what the level and range measure.
 * Use `Progress` for task completion and `Slider` for a value members can adjust.
 *
 * Pass `value` in the same units as `min` and `max` (0 and 100 by default).
 * Use `indicatorClassName` to change the fill color as capacity runs low.
 * To mark thresholds, position `children` absolutely on the track.
 */
function Meter({
	className,
	indicatorClassName,
	children,
	...props
}: MeterPrimitive.Root.Props & { indicatorClassName?: string }) {
	return (
		<MeterPrimitive.Root data-slot="meter" className={className} {...props}>
			<MeterPrimitive.Track
				data-slot="meter-track"
				className="relative block h-1 w-full rounded-full bg-muted"
			>
				<MeterPrimitive.Indicator
					data-slot="meter-indicator"
					className={cn("block h-full rounded-full bg-primary transition-all", indicatorClassName)}
				/>
				{children}
			</MeterPrimitive.Track>
		</MeterPrimitive.Root>
	);
}

export { Meter };
