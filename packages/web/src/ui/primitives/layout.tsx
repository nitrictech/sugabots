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

/** Arrange content vertically. Gap is measured in spacing steps. */
export function Stack({ gap, align, justify, className, ...props }: LayoutProps) {
	return <div {...props} className={cn(layout({ gap, align, justify }), "flex-col", className)} />;
}

/** Arrange related items horizontally. Wrap when they should continue on another line. */
export function Row({
	gap,
	align = "center",
	justify,
	wrap,
	className,
	...props
}: LayoutProps & { wrap?: boolean }) {
	return (
		<div
			{...props}
			className={cn(layout({ gap, align, justify }), wrap && "flex-wrap", className)}
		/>
	);
}
