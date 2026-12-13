import { Search } from "@nitric/suga-icons";
import type { KeyboardEvent } from "react";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/ui/primitives/input-group.tsx";

/** A box to search a list by typing. Escape clears it; Enter never submits a form around it. */
export function SearchField({
	label,
	value,
	onChange,
	placeholder = label,
	autoComplete,
	onKeyDown,
	className,
}: {
	/** Names the field for assistive technology, such as "Search models". */
	label: string;
	value: string;
	onChange: (value: string) => void;
	placeholder?: string;
	autoComplete?: string;
	/** Keys other than the Escape that clears it, such as arrows into the list it searches. */
	onKeyDown?: (event: KeyboardEvent<HTMLInputElement>) => void;
	className?: string;
}) {
	return (
		<InputGroup className={className}>
			<InputGroupAddon>
				<Search aria-hidden />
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
