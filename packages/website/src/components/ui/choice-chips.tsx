import { cva } from "class-variance-authority";
import { cn } from "cn";

/** Drawn as the landing page's buttons: the picked one as its primary, the rest as its secondary. */
const chip = cva("rounded-lg border text-sm font-medium transition-colors duration-150", {
	variants: {
		tone: {
			neutral: "px-3 py-1",
			// A size up, for the one choice a demo is about.
			brand: "px-3.5 py-1.5",
		},
		picked: {
			true: "border-landing-text bg-landing-text text-landing-page",
			false:
				"border-landing-control text-landing-secondary hover:border-landing-control-hover hover:text-landing-text-strong",
		},
	},
});

interface ChoiceChipsProps<T extends string> {
	/** The group's legend. */
	label: string;
	/**
	 * How the legend shows: above the chips by default, `sr-only` to screen
	 * readers only, or `float-left` as the first item in the chips' row (a
	 * floated legend is laid out as one of the fieldset's flex items).
	 */
	labelClassName?: string;
	/** Each choice's value and its text, in order. */
	options: Record<T, string>;
	value: T;
	onChange: (value: T) => void;
	tone?: "neutral" | "brand";
	className?: string;
}

/** A row of pressed-or-not chips choosing one of a few options, as the docs' demos offer them. */
export function ChoiceChips<T extends string>({
	label,
	labelClassName,
	options,
	value,
	onChange,
	tone = "neutral",
	className,
}: ChoiceChipsProps<T>) {
	return (
		<fieldset className={cn("flex flex-wrap items-center gap-2", className)}>
			<legend className={labelClassName}>{label}</legend>
			{(Object.keys(options) as T[]).map((option) => (
				<button
					key={option}
					type="button"
					aria-pressed={option === value}
					onClick={() => onChange(option)}
					className={chip({ tone, picked: option === value })}
				>
					{options[option]}
				</button>
			))}
		</fieldset>
	);
}
