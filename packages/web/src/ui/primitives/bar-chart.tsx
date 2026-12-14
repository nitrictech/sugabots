import { barY, defineChart } from "@tanstack/charts";
import { focusNearestX } from "@tanstack/charts/focus";
import { Chart } from "@tanstack/charts/react";
import { scaleBand } from "@tanstack/charts/scales/band";
import { scaleLinear } from "@tanstack/charts/scales/linear";
import { tooltip } from "@tanstack/charts/tooltip";
import { useMemo } from "react";

interface Bar {
	/** A unique category name, also used in the tooltip. */
	label: string;
	/** A nonnegative measurement. A missing measurement reserves its place on the axis. */
	value: number | null;
	highlighted?: boolean;
}

/**
 * Compare one series of values across ordered categories. Tab into the chart and use
 * the arrow keys to explore values, or tap a bar. Use ComparisonBar for a single row
 * whose exact value is already visible.
 */
export function BarChart({
	data,
	label,
	formatValue,
}: {
	data: readonly Bar[];
	/** Describe the series and its units for screen readers. */
	label: string;
	formatValue: (value: number) => string;
}) {
	const definition = useMemo(() => {
		const largest = Math.max(0, ...data.map((bar) => bar.value ?? 0));
		return defineChart({
			marks: [
				barY(data, {
					x: "label",
					y: (bar) => bar.value ?? 0,
					fill: (bar) => (bar.highlighted ? "var(--primary)" : "var(--chart-2)"),
					radius: 3,
				}),
			],
			scales: {
				x: { scale: () => scaleBand().paddingInner(0.24).paddingOuter(0.12), axis: false },
				y: { scale: scaleLinear().domain([0, largest || 1]), axis: false },
			},
			margin: 0,
			// Resolve the nearest slot before skipping missing values. Otherwise tapping
			// an empty slot can show the last available reading instead.
			focus: {
				...focusNearestX,
				resolve: (points, pointer) =>
					focusNearestX.resolve(points, pointer).filter((point) => point.datum.value !== null),
				navigation: (points) =>
					focusNearestX.navigation(points).filter((point) => point.datum.value !== null),
			},
			tooltip: {
				use: tooltip,
				format: ({ datum }) =>
					datum.value === null ? "" : `${datum.label}\n${formatValue(datum.value)}`,
			},
		});
	}, [data, formatValue]);

	return (
		<div className="h-24 min-w-0 rounded-sm border-b focus-within:ring-2 focus-within:ring-ring/50">
			<Chart
				definition={definition}
				ariaLabel={label}
				ariaDescription="Use the arrow keys to explore values."
				style={{ height: "100%" }}
			/>
		</div>
	);
}
