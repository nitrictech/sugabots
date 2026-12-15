import { type ReactNode, useId } from "react";
import {
	Field,
	FieldContent,
	FieldDescription,
	FieldLabel,
	FieldLegend,
	FieldSet,
	FieldTitle,
} from "@/ui/primitives/field.tsx";
import { RadioGroup, RadioGroupItem } from "@/ui/primitives/radio-group.tsx";

/**
 * Pick one of a few options, each a card saying what it means: shadcn's
 * choice cards, from its Field and RadioGroup. Side by side from a tablet's
 * width, one under another on a phone or when `stacked`, as for a longer list.
 * A `description`, such as why the choice can't be changed, shows under the
 * cards and is read with them.
 */
export function ChoiceCards<Value extends string>({
	label,
	value,
	onChange,
	options,
	description,
	disabled = false,
	stacked = false,
}: {
	label: string;
	value: Value;
	onChange: (value: Value) => void;
	options: readonly { value: Value; title: ReactNode; description: string }[];
	description?: string;
	disabled?: boolean;
	stacked?: boolean;
}) {
	const id = useId();
	const descriptionId = useId();
	return (
		<FieldSet>
			<FieldLegend id={id} variant="label">
				{label}
			</FieldLegend>
			<RadioGroup
				aria-labelledby={id}
				aria-describedby={description ? descriptionId : undefined}
				value={value}
				onValueChange={(chosen) => onChange(chosen as Value)}
				disabled={disabled}
				className={stacked ? "grid gap-3" : "grid gap-3 sm:auto-cols-fr sm:grid-flow-col"}
			>
				{options.map((option) => (
					<FieldLabel key={option.value} htmlFor={`${id}-${option.value}`}>
						<Field orientation="horizontal">
							<FieldContent>
								<FieldTitle>{option.title}</FieldTitle>
								<FieldDescription>{option.description}</FieldDescription>
							</FieldContent>
							<RadioGroupItem value={option.value} id={`${id}-${option.value}`} />
						</Field>
					</FieldLabel>
				))}
			</RadioGroup>
			{description && (
				<FieldDescription id={descriptionId} className="wrap-anywhere">
					{description}
				</FieldDescription>
			)}
		</FieldSet>
	);
}
