import { ListFilter } from "@nitric/suga-icons";
import type { KeyboardEvent } from "react";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/ui/primitives/input-group.tsx";

/**
 * Narrow the list in view as the member types. The caller filters the items.
 * Escape clears a nonempty filter and keeps the surrounding dialog open.
 * Enter does not submit a surrounding form.
 */
export function FilterField({
	label,
	value,
	onChange,
	placeholder = label,
	autoComplete,
	onKeyDown,
	className,
}: {
	/** Names the field for assistive technology, such as "Filter models". */
	label: string;
	value: string;
	onChange: (value: string) => void;
	placeholder?: string;
	autoComplete?: string;
	/** Handles keys such as arrows into the list, except the Escape that clears the filter. */
	onKeyDown?: (event: KeyboardEvent<HTMLInputElement>) => void;
	className?: string;
}) {
	return (
		<InputGroup className={className}>
			<InputGroupAddon>
				<ListFilter aria-hidden />
			</InputGroupAddon>
			<InputGroupInput
				type="search"
				value={value}
				onChange={(event) => onChange(event.target.value)}
				onKeyDown={(event) => {
					if (event.key === "Enter") event.preventDefault();
					if (event.key !== "Escape" || value === "") return onKeyDown?.(event);
					// Clearing takes this Escape, so a dialog around the field stays open.
					event.stopPropagation();
					onChange("");
				}}
				placeholder={placeholder}
				autoComplete={autoComplete}
				aria-label={label}
			/>
		</InputGroup>
	);
}
