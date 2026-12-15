import { Pencil } from "@nitric/suga-icons";
import { botPalettes, faceMarks, headShape } from "@sugabots/avatars";
import {
	type BotColor,
	type BotEyes,
	type BotShape,
	botColors,
	type ProjectColor,
	projectColors,
} from "@sugabots/contracts";
import { projectPalettes } from "@/lib/project-looks.ts";
import { ProjectInitial, type ProjectMarkSource } from "@/shell/SidebarProject.tsx";
import { Badge } from "@/ui/primitives/badge.tsx";
import { Popover, PopoverContent, PopoverTrigger } from "@/ui/primitives/popover.tsx";
import { RadioGroup, RadioGroupItem } from "@/ui/primitives/radio-group.tsx";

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
			<PopoverTrigger aria-label="Change color" className="relative shrink-0">
				<ProjectInitial project={project} size="lg" />
				<Badge variant="secondary" className="absolute -right-1.5 -bottom-1.5">
					<Pencil aria-hidden />
				</Badge>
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
			onValueChange={onChange}
			className="relative min-w-0 flex-1 gap-2.5"
			style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 2rem))` }}
		>
			{colors.map((color) => (
				<RadioGroupItem
					key={color}
					aria-label={color}
					value={color}
					// Keep the radio's extended hit area out of the neighboring swatches.
					className="h-auto w-full overflow-hidden"
					style={{ backgroundColor: swatch(color) }}
				/>
			))}
		</RadioGroup>
	);
}

/** A head shape alone, without eyes, in the current color, 44px square. */
export function ShapeGlyph({ shape }: { shape: BotShape }) {
	return (
		<svg aria-hidden viewBox="0 0 40 40" width={44} height={44} fill="currentColor">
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

/** A pair of eyes alone, without a head, in the current color, 44px across. */
export function EyesGlyph({ eyes }: { eyes: BotEyes }) {
	return (
		<svg aria-hidden viewBox="6 12 28 16" width={44} height={(44 * 16) / 28}>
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
