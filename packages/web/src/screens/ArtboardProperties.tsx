import { inspectedProperties } from "@sugabots/contracts/artboard-inspection";
import type { ArtboardPatch } from "@sugabots/contracts/artboard-patch";
import type { ArtboardLayer } from "@sugabots/contracts/artboard-source";
import {
	AlignCenter,
	AlignJustify,
	AlignLeft,
	AlignRight,
	Bold,
	Italic,
	Underline,
} from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { Button } from "@/ui/button.tsx";
import { ColorField, rgbHex } from "@/ui/color-field.tsx";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/ui/input-group.tsx";
import { NativeSelect, NativeSelectOption } from "@/ui/native-select.tsx";
import { Popover, PopoverContent, PopoverTrigger } from "@/ui/popover.tsx";
import { Separator } from "@/ui/separator.tsx";
import { Slider } from "@/ui/slider.tsx";
import { Toggle } from "@/ui/toggle.tsx";

type Property = (typeof inspectedProperties)[number];
type Props = {
	styles: readonly string[];
	hasText: boolean;
	commit: (edit: ArtboardPatch["edits"][number]) => void;
};
const weights = [
	"Thin",
	"Extra light",
	"Light",
	"Regular",
	"Medium",
	"Semi bold",
	"Bold",
	"Extra bold",
	"Black",
];
function styleFields({ styles, commit }: Props) {
	const value = (key: Property) => styles[inspectedProperties.indexOf(key)] ?? "";
	const save = (property: Property, next: string) =>
		commit({ op: "setStyle", property, value: next || null });
	const field = (key: Property, label: string, kind: "length" | "color" | "percent" = "length") => (
		<Field
			key={key + value(key)}
			label={label}
			kind={kind}
			value={value(key)}
			save={(next) => save(key, next)}
		/>
	);
	return { value, save, field };
}
function Field({
	label,
	kind,
	value,
	save,
}: {
	label: string;
	kind: "length" | "color" | "percent" | "text";
	value: string;
	save: (next: string) => void;
}) {
	const initial = shownValue(kind, value);
	const [text, setText] = useState(initial);
	const id = useId();
	const unit = kind === "length" ? "px" : kind === "percent" ? "%" : undefined;
	return (
		<fieldset
			className="min-w-0"
			onBlur={(event) => {
				if (event.currentTarget.contains(event.relatedTarget) || text === initial) return;
				save(savedValue(kind, text));
			}}
		>
			{kind === "color" ? (
				<ColorField id={id} label={label} value={text} placeholder="None" onChange={setText} />
			) : (
				<InputGroup>
					<InputGroupInput
						aria-label={label}
						value={text}
						onChange={(event) => setText(event.target.value)}
						onKeyDown={(event) => {
							if (event.key === "Enter" && !event.nativeEvent.isComposing)
								event.currentTarget.blur();
						}}
					/>
					{unit && numbers.test(text) && (
						<InputGroupAddon align="inline-end">{unit}</InputGroupAddon>
					)}
				</InputGroup>
			)}
		</fieldset>
	);
}
const number = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;
const numbers = /^\s*[+-]?[\d.]+(?:\s+[+-]?[\d.]+)*\s*$/;
function shownValue(kind: "length" | "color" | "percent" | "text", value: string) {
	const rounded = (n: number) => String(Number(n.toFixed(2)));
	if (kind === "text") return value;
	if (kind === "percent") return rounded(Number(value) * 100);
	if (kind === "color") return /^rgba\(.*, 0\)$/.test(value) ? "" : (rgbHex(value) ?? value);
	return value.replace(/-?\d*\.?\d+/g, (n) => rounded(Number(n))).replace(/(\d)px\b/g, "$1");
}
function savedValue(kind: "length" | "color" | "percent" | "text", text: string) {
	if (kind === "text") return text;
	const trimmed = text.trim();
	if (kind === "percent") return number.test(trimmed) ? String(Number(trimmed) / 100) : trimmed;
	if (kind !== "length") return trimmed;
	return trimmed
		.split(/\s+/)
		.map((part) => (number.test(part) ? `${part}px` : part))
		.join(" ");
}
const alignments = [
	["left", AlignLeft],
	["center", AlignCenter],
	["right", AlignRight],
	["justify", AlignJustify],
] as const;
function Alignment({ current, save }: { current: string; save: (next: string) => void }) {
	return (
		<fieldset aria-label="Alignment" className="flex">
			{alignments.map(([alignment, Icon]) => {
				const next =
					current === "start" || current === "end"
						? (({ left: "start", right: "end" } as Record<string, string>)[alignment] ?? alignment)
						: alignment;
				return (
					<Toggle
						key={alignment}
						size="sm"
						pressed={current === next}
						aria-label={`Align ${next}`}
						onPressedChange={() => save(next)}
					>
						<Icon />
					</Toggle>
				);
			})}
		</fieldset>
	);
}
export function ToolbarStyles(props: Props) {
	const { field, save, value } = styleFields(props);
	const color = props.hasText ? "color" : "background-color";
	const label = props.hasText ? "Text color" : "Fill";
	const decorations = value("text-decoration-line")
		.split(" ")
		.filter((v) => v !== "none" && v);
	const alignment =
		alignments.find(([name]) => name === value("text-align"))?.[1] ??
		(value("text-align") === "end" ? AlignRight : AlignLeft);
	const AlignIcon = alignment;
	return (
		<>
			{props.hasText && (
				<>
					<div className="w-20">{field("font-size", "Font size")}</div>
					<Toggle
						size="sm"
						aria-label="Bold"
						pressed={Number(value("font-weight")) >= 600}
						onPressedChange={(pressed) => save("font-weight", pressed ? "700" : "400")}
					>
						<Bold />
					</Toggle>
					<Toggle
						size="sm"
						aria-label="Italic"
						pressed={value("font-style") === "italic"}
						onPressedChange={(pressed) => save("font-style", pressed ? "italic" : "normal")}
					>
						<Italic />
					</Toggle>
					<Toggle
						size="sm"
						aria-label="Underline"
						pressed={decorations.includes("underline")}
						onPressedChange={(pressed) =>
							save(
								"text-decoration-line",
								(pressed
									? [...decorations, "underline"]
									: decorations.filter((v) => v !== "underline")
								).join(" ") || "none",
							)
						}
					>
						<Underline />
					</Toggle>
				</>
			)}
			<Popover>
				<PopoverTrigger aria-label={label} render={<Button variant="ghost" size="icon-xs" />}>
					<span className="size-4 rounded border" style={{ backgroundColor: value(color) }} />
				</PopoverTrigger>
				<PopoverContent>{field(color, label, "color")}</PopoverContent>
			</Popover>
			{props.hasText && (
				<Popover>
					<PopoverTrigger
						aria-label="Text alignment"
						render={<Button variant="ghost" size="icon-xs" />}
					>
						<AlignIcon />
					</PopoverTrigger>
					<PopoverContent className="w-fit">
						<Alignment current={value("text-align")} save={(next) => save("text-align", next)} />
					</PopoverContent>
				</Popover>
			)}
			<Separator orientation="vertical" />
		</>
	);
}
function OpacitySlider({
	labelledBy,
	opacity,
	save,
}: {
	labelledBy: string;
	opacity: number;
	save: (next: string) => void;
}) {
	const [percent, setPercent] = useState(Math.round(opacity * 100));
	const first = (next: number | readonly number[]) =>
		typeof next === "number" ? next : (next[0] ?? percent);
	return (
		<Slider
			aria-labelledby={labelledBy}
			value={[percent]}
			onValueChange={(next) => setPercent(first(next))}
			onValueCommitted={(next) => save(String(first(next) / 100))}
		/>
	);
}
function Row({ label, children }: { label: ReactNode; children: ReactNode }) {
	return (
		<div className="grid grid-cols-3 items-center gap-2">
			<span className="text-xs text-muted-foreground">{label}</span>
			<div className="col-span-2 min-w-0">{children}</div>
		</div>
	);
}
function Section({ name, children }: { name: string; children: ReactNode }) {
	return (
		<section className="grid gap-1.5 border-b py-2">
			<h3 className="text-xs font-semibold">{name}</h3>
			{children}
		</section>
	);
}
export function ArtboardProperties(props: Props & { layer: ArtboardLayer; alt: string }) {
	const { layer, alt, hasText, commit } = props;
	const { field, save, value } = styleFields(props);
	const weight = value("font-weight");
	const opacityLabel = useId();
	return (
		<>
			{layer.styleEditable && (
				<>
					{hasText && (
						<Section name="Text">
							<Row label="Weight">
								<NativeSelect
									aria-label="Weight"
									className="w-full"
									value={weight}
									onChange={(event) => save("font-weight", event.target.value)}
								>
									{!weights.some((_, i) => String((i + 1) * 100) === weight) && (
										<NativeSelectOption value={weight}>
											{Number(Number(weight).toFixed(2))}
										</NativeSelectOption>
									)}
									{weights.map((label, i) => (
										<NativeSelectOption key={label} value={(i + 1) * 100}>
											{label}
										</NativeSelectOption>
									))}
								</NativeSelect>
							</Row>
							<Row label="Size">{field("font-size", "Text size")}</Row>
							<Row label="Spacing">
								<div className="grid grid-cols-2 gap-1">
									{field("line-height", "Line height")}
									{field("letter-spacing", "Letter spacing")}
								</div>
							</Row>
							<Row label="Color">{field("color", "Text color", "color")}</Row>
							<Row label="Align">
								<Alignment
									current={value("text-align")}
									save={(next) => save("text-align", next)}
								/>
							</Row>
						</Section>
					)}
					<Section name="Size">
						<Row label="Width">{field("width", "Width")}</Row>
						<Row label="Height">{field("height", "Height")}</Row>
					</Section>
					<Section name="Layout">
						<Row label="Padding">{field("padding", "Padding")}</Row>
						<Row label="Margin">{field("margin", "Margin")}</Row>
						{["flex", "inline-flex", "grid", "inline-grid"].includes(value("display")) && (
							<Row label="Gap">{field("gap", "Gap")}</Row>
						)}
					</Section>
					<Section name="Appearance">
						<Row label="Fill">{field("background-color", "Fill", "color")}</Row>
						<Row label={<span id={opacityLabel}>Opacity</span>}>
							<div className="grid grid-cols-2 items-center gap-2">
								{field("opacity", "Opacity", "percent")}
								<OpacitySlider
									key={value("opacity")}
									labelledBy={opacityLabel}
									opacity={Number(value("opacity"))}
									save={(next) => save("opacity", next)}
								/>
							</div>
						</Row>
						<Row label="Corner radius">{field("border-radius", "Corner radius")}</Row>
					</Section>
				</>
			)}
			{layer.tag === "img" && (
				<Section name="Images">
					<Row label="Alt text">
						<Field
							key={alt}
							label="Alt text"
							kind="text"
							value={alt}
							save={(next) => commit({ op: "setAttribute", name: "alt", value: next })}
						/>
					</Row>
				</Section>
			)}
		</>
	);
}
