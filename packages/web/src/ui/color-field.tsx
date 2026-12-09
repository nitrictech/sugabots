import type { ComponentProps } from "react";
import { Input } from "@/ui/input.tsx";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/ui/input-group.tsx";

export function ColorField({
	label,
	value,
	onChange,
	picker,
	...props
}: {
	label: string;
	value: string;
	onChange: (value: string) => void;
	picker?: Pick<ComponentProps<typeof Input>, "ref" | "onBlur">;
} & Pick<ComponentProps<typeof InputGroupInput>, "id" | "onBlur" | "readOnly" | "placeholder">) {
	return (
		<InputGroup>
			<InputGroupAddon>
				<Input
					type="color"
					aria-label={`${label} picker`}
					className="size-6 p-0"
					value={/^#[\da-f]{6}$/i.test(value) ? value : (rgbHex(value) ?? "#000000")}
					onInput={(event) => onChange(event.currentTarget.value)}
					{...picker}
				/>
			</InputGroupAddon>
			<InputGroupInput
				aria-label={label}
				value={value}
				onChange={(event) => onChange(event.currentTarget.value)}
				onKeyDown={(event) => {
					if (event.key === "Enter" && !event.nativeEvent.isComposing) event.currentTarget.blur();
				}}
				{...props}
			/>
		</InputGroup>
	);
}
/** Gets a computed `rgb(r, g, b)` color as `#rrggbb`, and nothing for any other color. */
export function rgbHex(value: string) {
	const rgbComponents = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(value);
	return rgbComponents
		? "#" +
				rgbComponents
					.slice(1)
					.map((component) => Number(component).toString(16).padStart(2, "0"))
					.join("")
		: undefined;
}
