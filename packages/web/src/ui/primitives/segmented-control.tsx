import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import { cn } from "cn";

/**
 * A pick-one row of short options side by side, such as Dark / Light / System,
 * with the chosen one raised. Arrow keys move the choice and only the chosen
 * option is in the tab order. Name it with `aria-label`; give it a `value` none
 * of its options has when none of them describes the current state.
 */
export function SegmentedControl<Value extends string>({
	options,
	value,
	onValueChange,
	className,
	...props
}: Omit<RadioGroup.Props<Value>, "children" | "value" | "className"> & {
	/** Where it sits and how wide it is; its options share any room it is given. */
	className?: string;
	options: readonly { value: Value; label: string }[];
	value: Value | null;
}) {
	return (
		<RadioGroup<Value | null>
			// Null, not undefined, keeps the group controlled while no option is chosen.
			value={value}
			onValueChange={(next, details) => next !== null && onValueChange?.(next, details)}
			className={cn(
				"flex shrink-0 rounded-lg bg-secondary p-0.5 data-disabled:opacity-50",
				className,
			)}
			{...props}
		>
			{options.map((option) => (
				<Radio.Root
					key={option.value}
					value={option.value}
					className="focus-ring grow cursor-pointer rounded-md px-3 py-1 text-center font-medium text-muted-foreground text-xs transition-colors data-checked:bg-background data-checked:shadow-xs data-disabled:cursor-default data-checked:text-foreground"
				>
					{option.label}
				</Radio.Root>
			))}
		</RadioGroup>
	);
}
