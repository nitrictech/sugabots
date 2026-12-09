import { botPalettes, faceMarks, headShape } from "@sugabots/avatars";
import {
	type BotColor,
	type BotEyes,
	type BotShape,
	botColors,
	botEyes,
	botShapes,
	type ProjectColor,
	projectColors,
} from "@sugabots/contracts";
import { Palette } from "lucide-react";
import { type CSSProperties, useId } from "react";
import { projectPalettes } from "@/lib/project-looks.ts";
import { ProjectInitial, type ProjectMarkSource } from "@/shell/SidebarProject.tsx";
import { SettingsControlRow } from "@/ui/patterns/settings-page.tsx";
import { Button } from "@/ui/primitives/button.tsx";
import { Popover, PopoverContent, PopoverTrigger } from "@/ui/primitives/popover.tsx";
import { RadioGroup, RadioGroupItem } from "@/ui/primitives/radio-group.tsx";

/*
 * Choosing how a bot looks: one of the bot colors, one of the head shapes
 * and one of the eye styles; and a project's color, from its own eight. Each is a
 * set of radio buttons, so arrow keys move the choice. The shapes and
 * eyes are drawn alone on neutral chips, since the face shown above the picker
 * already carries the color. All of a bot's sets span the full row so their
 * edges line up.
 */

/** AvatarPicker renders a bot's Color, Shape and Eyes rows, for a `SettingsGroup` under a preview of the face. */
export function AvatarPicker({
	color,
	shape,
	eyes,
	onColorChange,
	onShapeChange,
	onEyesChange,
}: {
	color: BotColor;
	shape: BotShape;
	eyes: BotEyes;
	onColorChange: (color: BotColor) => void;
	onShapeChange: (shape: BotShape) => void;
	onEyesChange: (eyes: BotEyes) => void;
}) {
	return (
		<>
			<SettingsControlRow label="Color" stackOnPhone>
				<BotColorPicker value={color} onChange={onColorChange} />
			</SettingsControlRow>
			<SettingsControlRow label="Shape" stackOnPhone>
				<ShapePicker value={shape} onChange={onShapeChange} />
			</SettingsControlRow>
			<SettingsControlRow label="Eyes" stackOnPhone>
				<EyesPicker value={eyes} onChange={onEyesChange} />
			</SettingsControlRow>
		</>
	);
}

/** BotColorPicker picks a bot's color from the bot palette, in rows of eight. */
export function BotColorPicker({
	value,
	onChange,
}: {
	value: BotColor;
	onChange: (color: BotColor) => void;
}) {
	return (
		<Swatches
			colors={botColors}
			swatch={(color) => botPalettes[color].face}
			value={value}
			onChange={onChange}
			columns={8}
		/>
	);
}

/**
 * A project's tile, as the sidebar shows it, which opens the project palette
 * to recolor it: the color matters less for a project than for a bot, so it
 * takes no row of its own.
 */
export function ProjectColorPicker({
	project,
	onChange,
}: {
	project: ProjectMarkSource;
	onChange: (color: ProjectColor) => void;
}) {
	return (
		<Popover>
			<PopoverTrigger
				aria-label="Change color"
				render={
					<Button
						variant="ghost"
						className="group/tile relative size-auto shrink-0 rounded-xl p-0 hover:bg-transparent"
					/>
				}
			>
				<ProjectInitial project={project} size="lg" />
				<span className="absolute -right-1 -bottom-1 grid size-5 place-items-center rounded-full bg-popover text-muted-foreground ring-1 ring-border transition-colors group-hover/tile:text-foreground">
					<Palette className="size-3" aria-hidden />
				</span>
			</PopoverTrigger>
			<PopoverContent align="start" aria-label="Project color" className="w-auto">
				<Swatches
					colors={projectColors}
					columns={4}
					swatch={(color) => projectPalettes[color].swatch}
					value={project.color}
					onChange={onChange}
				/>
			</PopoverContent>
		</Popover>
	);
}

function Swatches<Color extends string>({
	colors,
	swatch,
	value,
	onChange,
	columns,
}: {
	colors: readonly Color[];
	/** How a color is drawn as its round swatch. */
	swatch: (color: Color) => string;
	value: Color;
	onChange: (color: Color) => void;
	/** How many swatches go in each row: up to 32px each, shrinking to fit a narrow row. */
	columns: number;
}) {
	return (
		<RadioGroup
			aria-label="Color"
			value={value}
			onValueChange={(chosen) => onChange(chosen as Color)}
			className="min-w-0 flex-1 gap-2.5"
			style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 2rem))` }}
		>
			{colors.map((color) => (
				<RadioGroupItem
					key={color}
					value={color}
					aria-label={color}
					// The chosen one is ringed by an outline set out from it, so the gap shows whatever is behind.
					className="size-auto w-full cursor-pointer border-0 bg-(--swatch) after:hidden data-checked:bg-(--swatch) data-checked:outline-2 data-checked:outline-offset-2 data-checked:outline-(--swatch) dark:bg-(--swatch) dark:data-checked:bg-(--swatch)"
					style={{ "--swatch": swatch(color) } as CSSProperties}
				/>
			))}
		</RadioGroup>
	);
}

function ShapePicker({
	value,
	onChange,
}: {
	value: BotShape;
	onChange: (shape: BotShape) => void;
}) {
	const name = useId();
	return (
		<fieldset className="m-0 grid flex-1 grid-cols-7 gap-1.5 border-0 p-0">
			<legend className="sr-only">Shape</legend>
			{botShapes.map((shape) => (
				<label
					key={shape}
					className="grid h-9 cursor-pointer place-items-center rounded-lg bg-secondary max-sm:aspect-square max-sm:h-auto text-foreground transition-colors has-checked:bg-primary has-checked:text-primary-foreground has-focus-visible:outline-2 has-focus-visible:outline-ring has-focus-visible:outline-offset-4"
				>
					<input
						type="radio"
						name={name}
						value={shape}
						aria-label={shape}
						checked={value === shape}
						onChange={() => onChange(shape)}
						className="sr-only"
					/>
					<ShapeGlyph shape={shape} />
				</label>
			))}
		</fieldset>
	);
}

/** A head shape alone, without eyes, in the current color, `size` pixels square. */
export function ShapeGlyph({ shape, size = 20 }: { shape: BotShape; size?: number }) {
	return (
		<svg aria-hidden viewBox="0 0 40 40" width={size} height={size} fill="currentColor">
			{headShape(shape).parts.map((part) =>
				part.kind === "circle" ? (
					<circle key={`${part.cx}-${part.cy}`} cx={part.cx} cy={part.cy} r={part.r} />
				) : (
					<path key={part.d} d={part.d} />
				),
			)}
		</svg>
	);
}

function EyesPicker({ value, onChange }: { value: BotEyes; onChange: (eyes: BotEyes) => void }) {
	const name = useId();
	return (
		<fieldset className="m-0 grid flex-1 grid-cols-5 gap-1.5 border-0 p-0">
			<legend className="sr-only">Eyes</legend>
			{botEyes.map((eyes) => (
				<label
					key={eyes}
					className="grid h-8 cursor-pointer place-items-center rounded-lg bg-secondary max-sm:h-11 text-foreground transition-colors has-checked:bg-primary has-checked:text-primary-foreground has-focus-visible:outline-2 has-focus-visible:outline-ring has-focus-visible:outline-offset-4"
				>
					<input
						type="radio"
						name={name}
						value={eyes}
						aria-label={eyes}
						checked={value === eyes}
						onChange={() => onChange(eyes)}
						className="sr-only"
					/>
					<EyesGlyph eyes={eyes} />
				</label>
			))}
		</fieldset>
	);
}

/** A pair of eyes alone, without a head, in the current color, `width` pixels across. */
export function EyesGlyph({ eyes, width = 34 }: { eyes: BotEyes; width?: number }) {
	return (
		<svg
			aria-hidden
			viewBox="6 12 28 16"
			width={width}
			height={(width * 16) / 28}
			className="text-current"
		>
			{faceMarks(eyes).map((mark, index) =>
				mark.shape === "circle" ? (
					// biome-ignore lint/suspicious/noArrayIndexKey: a face's marks are fixed and never reorder.
					<circle key={index} cx={mark.cx} cy={mark.cy} r={mark.r} fill="currentColor" />
				) : mark.shape === "rect" ? (
					<rect
						// biome-ignore lint/suspicious/noArrayIndexKey: as above.
						key={index}
						x={mark.x}
						y={mark.y}
						width={mark.width}
						height={mark.height}
						rx={mark.rx}
						fill="currentColor"
					/>
				) : (
					<path
						// biome-ignore lint/suspicious/noArrayIndexKey: as above.
						key={index}
						d={mark.d}
						fill="none"
						stroke="currentColor"
						strokeWidth={mark.strokeWidth}
						strokeLinecap="round"
					/>
				),
			)}
		</svg>
	);
}
