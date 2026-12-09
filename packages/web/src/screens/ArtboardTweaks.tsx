import {
	acceptsPropertyValue,
	type Property,
	type PropertyValue,
} from "@sugabots/contracts/artboard-properties";
import { useEffect, useEffectEvent, useId, useRef, useState } from "react";
import { ColorField } from "@/ui/color-field.tsx";
import { Label } from "@/ui/label.tsx";
import { NativeSelect, NativeSelectOption } from "@/ui/native-select.tsx";
import { Slider } from "@/ui/slider.tsx";
import { Switch } from "@/ui/switch.tsx";
import { Textarea } from "@/ui/textarea.tsx";

export function TweakControl({
	name,
	disabled,
	onKeyboardSave,
	field,
	preview,
	commit,
}: {
	name: string;
	disabled: boolean;
	onKeyboardSave: () => void;
	field: Property;
	preview: (value: PropertyValue) => void;
	commit: (value: PropertyValue) => Promise<boolean>;
}) {
	const id = useId();
	const colorInput = useRef<HTMLInputElement>(null);
	const [value, setValue] = useState(field.default);
	const pending = useRef<PropertyValue>(undefined);
	function change(next: PropertyValue) {
		pending.current = next;
		setValue(next);
		preview(next);
	}
	async function save() {
		const next = pending.current;
		pending.current = undefined;
		if (next !== undefined && next !== field.default && !(await commit(next))) {
			setValue(field.default);
			preview(field.default);
		}
	}
	function choose(next: PropertyValue) {
		change(next);
		void save();
	}
	const acceptColor = useEffectEvent((event: Event) =>
		choose((event.target as HTMLInputElement).value),
	);
	useEffect(() => {
		const input = colorInput.current;
		input?.addEventListener("change", acceptColor);
		return () => input?.removeEventListener("change", acceptColor);
	}, []);
	return (
		<div className="grid gap-1">
			<Label id={`${id}-label`} htmlFor={id}>
				{field.label}
				{field.type === "number" && (
					<span aria-hidden="true" className="ml-2 text-muted-foreground">
						{value}
					</span>
				)}
			</Label>
			{field.type === "boolean" ? (
				<Switch
					id={id}
					aria-label={field.label}
					checked={value === true}
					onCheckedChange={choose}
				/>
			) : field.type === "choice" ? (
				<NativeSelect id={id} value={String(value)} onChange={(e) => choose(e.target.value)}>
					{field.options.map((option) => (
						<NativeSelectOption key={option} value={option}>
							{option}
						</NativeSelectOption>
					))}
				</NativeSelect>
			) : field.type === "text" ? (
				<Textarea
					id={id}
					value={String(value)}
					maxLength={2048}
					onChange={(e) => change(e.target.value)}
					onBlur={save}
				/>
			) : field.type === "color" ? (
				<ColorField
					id={id}
					label={field.label}
					value={String(value)}
					onChange={(next) => {
						if (acceptsPropertyValue(field, next)) change(next);
						else setValue(next);
					}}
					onBlur={() => {
						if (!acceptsPropertyValue(field, value)) {
							pending.current = undefined;
							setValue(field.default);
							preview(field.default);
							return;
						}
						void save();
					}}
					picker={{ ref: colorInput, onBlur: save }}
				/>
			) : (
				<Slider
					disabled={disabled}
					id={id}
					aria-labelledby={`${id}-label`}
					data-tweak={name}
					min={field.min}
					max={field.max}
					step={field.step}
					value={[Number(value)]}
					onValueChange={(next) =>
						change(typeof next === "number" ? next : (next[0] ?? field.default))
					}
					onValueCommitted={(_, details) => {
						if (details.reason === "keyboard") return;
						void save();
					}}
					onKeyUp={() => {
						if (pending.current !== undefined && pending.current !== field.default)
							onKeyboardSave();
						void save();
					}}
					onBlur={save}
					onPointerCancel={() => {
						change(field.default);
						pending.current = undefined;
					}}
				/>
			)}
		</div>
	);
}
