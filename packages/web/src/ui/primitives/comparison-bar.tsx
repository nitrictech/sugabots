import { cn } from "cn";

/**
 * Show a row's value relative to the largest in a list. Always include the label and
 * exact value in the row. Use Meter for capacity and BarChart for interactive values.
 */
export function ComparisonBar({
	value,
	max,
	color,
	className,
}: {
	value: number;
	max: number;
	/** A color from the data, such as a bot's assigned color. */
	color?: string;
	className?: string;
}) {
	const share = max > 0 ? Math.min(1, Math.max(0, value / max)) : 0;
	return (
		<span aria-hidden className={cn("block h-1 rounded-full bg-muted", className)}>
			<span
				className="block h-full rounded-full bg-muted-foreground"
				style={{ width: `${share * 100}%`, backgroundColor: color }}
			/>
		</span>
	);
}
