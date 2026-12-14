import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "cn";
import type { ContentProps } from "./content.ts";

const layout = cva("flex", {
	variants: {
		gap: {
			0: "gap-0",
			0.5: "gap-0.5",
			1: "gap-1",
			1.5: "gap-1.5",
			2: "gap-2",
			2.5: "gap-2.5",
			3: "gap-3",
			3.5: "gap-3.5",
			4: "gap-4",
			5: "gap-5",
			6: "gap-6",
			8: "gap-8",
			10: "gap-10",
			12: "gap-12",
		},
		align: {
			start: "items-start",
			center: "items-center",
			end: "items-end",
			stretch: "items-stretch",
			baseline: "items-baseline",
		},
		justify: {
			start: "justify-start",
			center: "justify-center",
			end: "justify-end",
			between: "justify-between",
		},
	},
});

type LayoutProps = ContentProps & VariantProps<typeof layout>;

/**
 * Space related items vertically. Use Row for a horizontal group or a grid for two dimensions.
 * Keep a semantic form or list when it already provides the structure. Nest stacks to separate
 * groups more than their contents. Gap uses spacing steps and leaves both ends flush.
 * Children stretch across the column by default. Use align across it and justify along its height.
 */
export function Stack({ gap, align, justify, className, ...props }: LayoutProps) {
	return <div {...props} className={cn(layout({ gap, align, justify }), "flex-col", className)} />;
}

/**
 * Align related items such as actions or tags side by side. Use Stack for a column
 * and Table for records with shared columns. Gap separates neighbors and wrapped lines.
 * Items start at the leading edge and align to the vertical center by default.
 */
export function Row({
	gap,
	align = "center",
	justify,
	wrap,
	className,
	...props
}: LayoutProps & {
	/** Let items continue on another line in reading order. The default keeps one line. */
	wrap?: boolean;
}) {
	return (
		<div
			{...props}
			className={cn(layout({ gap, align, justify }), wrap && "flex-wrap", className)}
		/>
	);
}
