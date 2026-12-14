import { connectorLetters } from "@sugabots/contracts";
import type { LucideIcon } from "lucide-react";

/** `xs` is for a mark inline in a line of text, where a tile would tower over it. */
const sizes = {
	xs: { box: "size-4 rounded-xs", glyph: "size-2.5", letters: "text-xs" },
	md: { box: "size-6 rounded-sm", glyph: "size-3.5", letters: "text-xs" },
	sm: { box: "size-8 rounded-lg", glyph: "size-4", letters: "text-xs" },
	tile: { box: "size-9 rounded-lg", glyph: "size-5", letters: "text-xs" },
	default: { box: "size-10 rounded-xl", glyph: "size-5", letters: "text-xs" },
	lg: { box: "size-11 rounded-xl", glyph: "size-6", letters: "text-sm" },
} as const;

/**
 * Identifies a connector by its logo or by letters on a neutral tile. Show the
 * connector's name beside the mark because assistive technology skips the mark.
 * Use `Avatar` for a member or bot image.
 */
export function ConnectorMark({
	markId,
	name,
	size = "default",
	icon: Icon,
}: {
	/** The built-in connector ID used to look up the logo. */
	markId?: string;
	/** Supplies up to two letters when the ID is missing or has no logo. */
	name: string;
	/** From smallest to largest, `xs`, `md`, `sm`, `tile`, `default`, `lg`. */
	size?: keyof typeof sizes;
	/** A Lucide icon overrides the logo or letters, as when a computer asks to reach a host. */
	icon?: LucideIcon;
}) {
	const glyph = markId ? marks[markId] : undefined;
	const color = markId ? colorMarks[markId] : undefined;
	const { box, glyph: glyphSize, letters } = sizes[size];
	if (Icon) {
		return (
			<span
				aria-hidden
				className={`grid shrink-0 place-items-center bg-border text-foreground ${box}`}
			>
				<Icon className={glyphSize} strokeWidth={2} />
			</span>
		);
	}
	if (color) {
		return (
			<span
				aria-hidden
				className={
					color.hex
						? `grid shrink-0 place-items-center ${box}`
						: `grid shrink-0 place-items-center border border-border bg-popover ${box}`
				}
				style={
					color.hex
						? { backgroundColor: `color-mix(in oklab, ${color.hex} 14%, var(--popover))` }
						: undefined
				}
			>
				<svg viewBox={color.viewBox} className={glyphSize} aria-hidden>
					<g transform={color.transform}>
						{color.paths.map((path) => (
							<path
								key={path.d.slice(0, 40)}
								d={path.d}
								fill={path.fill ?? "none"}
								stroke={path.stroke}
								strokeWidth={path.strokeWidth}
								strokeLinecap={path.strokeLinecap}
							/>
						))}
					</g>
				</svg>
			</span>
		);
	}
	if (glyph) {
		return (
			<span
				aria-hidden
				className={`grid shrink-0 place-items-center ${box}`}
				style={{
					backgroundColor: `color-mix(in oklab, ${glyph.hex} 14%, var(--popover))`,
					color: darkBrands.has(markId ?? "") ? "var(--foreground)" : glyph.hex,
				}}
			>
				<svg viewBox="0 0 24 24" className={glyphSize} fill="currentColor" aria-hidden>
					<path d={glyph.d} />
				</svg>
			</span>
		);
	}
	return (
		<span
			aria-hidden
			className={`grid shrink-0 place-items-center bg-border font-semibold text-foreground ${box} ${letters}`}
		>
			{connectorLetters(name)}
		</span>
	);
}

/** Brands whose color is near black use the foreground color to stay legible in dark mode. */
const darkBrands = new Set(["notion", "github"]);

/**
 * Single-color logos use the brand color on a tint of that color. Keep the
 * brands' published SVG paths from Simple Icons (CC0) here so a settings page
 * doesn't have to load them from another site.
 */
const marks: Record<string, { hex: string; d: string }> = {
	github: {
		hex: "#181717",
		d: "M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12",
	},
	linear: {
		hex: "#5E6AD2",
		d: "M2.886 4.18A11.982 11.982 0 0 1 11.99 0C18.624 0 24 5.376 24 12.009c0 3.64-1.62 6.903-4.18 9.105L2.887 4.18ZM1.817 5.626l16.556 16.556c-.524.33-1.075.62-1.65.866L.951 7.277c.247-.575.537-1.126.866-1.65ZM.322 9.163l14.515 14.515c-.71.172-1.443.282-2.195.322L0 11.358a12 12 0 0 1 .322-2.195Zm-.17 4.862 9.823 9.824a12.02 12.02 0 0 1-9.824-9.824Z",
	},
	stripe: {
		hex: "#635BFF",
		d: "M13.976 9.15c-2.172-.806-3.356-1.426-3.356-2.409 0-.831.683-1.305 1.901-1.305 2.227 0 4.515.858 6.09 1.631l.89-5.494C18.252.975 15.697 0 12.165 0 9.667 0 7.589.654 6.104 1.872 4.56 3.147 3.757 4.992 3.757 7.218c0 4.039 2.467 5.76 6.476 7.219 2.585.92 3.445 1.574 3.445 2.583 0 .98-.84 1.545-2.354 1.545-1.875 0-4.965-.921-6.99-2.109l-.9 5.555C5.175 22.99 8.385 24 11.714 24c2.641 0 4.843-.624 6.328-1.813 1.664-1.305 2.525-3.236 2.525-5.732 0-4.128-2.524-5.851-6.594-7.305h.003z",
	},
	notion: {
		hex: "#000000",
		d: "M4.459 4.208c.746.606 1.026.56 2.428.466l13.215-.793c.28 0 .047-.28-.046-.326L17.86 1.968c-.42-.326-.981-.7-2.055-.607L3.01 2.295c-.466.046-.56.28-.374.466zm.793 3.08v13.904c0 .747.373 1.027 1.214.98l14.523-.84c.841-.046.935-.56.935-1.167V6.354c0-.606-.233-.933-.748-.887l-15.177.887c-.56.047-.747.327-.747.933zm14.337.745c.093.42 0 .84-.42.888l-.7.14v10.264c-.608.327-1.168.514-1.635.514-.748 0-.935-.234-1.495-.933l-4.577-7.186v6.952L12.21 19s0 .84-1.168.84l-3.222.186c-.093-.186 0-.653.327-.746l.84-.233V9.854L7.822 9.76c-.094-.42.14-1.026.793-1.073l3.456-.233 4.764 7.279v-6.44l-1.215-.139c-.093-.514.28-.887.747-.933zM1.936 1.035l13.31-.98c1.634-.14 2.055-.047 3.082.7l4.249 2.986c.7.513.934.653.934 1.213v16.378c0 1.026-.373 1.634-1.68 1.726l-15.458.934c-.98.047-1.448-.093-1.962-.747l-3.129-4.06c-.56-.747-.793-1.306-.793-1.96V2.667c0-.839.374-1.54 1.447-1.632z",
	},
	sentry: {
		hex: "#362D59",
		d: "M13.91 2.505c-.873-1.448-2.972-1.448-3.844 0L6.904 7.92a15.478 15.478 0 0 1 8.53 12.811h-2.221A13.301 13.301 0 0 0 5.784 9.814l-2.926 5.06a7.65 7.65 0 0 1 4.435 5.848H2.194a.365.365 0 0 1-.298-.534l1.413-2.402a5.16 5.16 0 0 0-1.614-.913L.296 19.275a2.182 2.182 0 0 0 .812 2.999 2.24 2.24 0 0 0 1.086.288h6.983a9.322 9.322 0 0 0-3.845-8.318l1.11-1.922a11.47 11.47 0 0 1 4.95 10.24h5.915a17.242 17.242 0 0 0-7.885-15.28l2.244-3.845a.37.37 0 0 1 .504-.13c.255.14 9.75 16.708 9.928 16.9a.365.365 0 0 1-.327.543h-2.287c.029.612.029 1.223 0 1.831h2.297a2.206 2.206 0 0 0 1.922-3.31z",
	},
	jira: {
		hex: "#0052CC",
		d: "M11.571 11.513H0a5.218 5.218 0 0 0 5.232 5.215h2.13v2.057A5.215 5.215 0 0 0 12.575 24V12.518a1.005 1.005 0 0 0-1.005-1.005zm5.723-5.756H5.736a5.215 5.215 0 0 0 5.215 5.214h2.129v2.058a5.218 5.218 0 0 0 5.215 5.214V6.758a1.001 1.001 0 0 0-1.001-1.001zM23.013 0H11.455a5.215 5.215 0 0 0 5.215 5.215h2.129v2.057A5.215 5.215 0 0 0 24 12.483V1.005A1.001 1.001 0 0 0 23.013 0Z",
	},
};

/**
 * Preserve the published colors and strokes of these logos. A neutral tile
 * lets the colors of a multicolor logo stand out.
 */
const colorMarks: Record<
	string,
	{
		viewBox: string;
		transform?: string;
		/** Set for a monochrome brand so the tile tints its panel the same way `marks` does. */
		hex?: string;
		paths: Array<{
			d: string;
			fill?: string;
			stroke?: string;
			strokeWidth?: number;
			strokeLinecap?: "round" | "butt" | "square";
		}>;
	}
> = {
	suga: {
		viewBox: "0 0 550 550",
		hex: "#000000",
		paths: [
			{
				d: "M225 28.8675C255.94 11.0042 294.06 11.0042 325 28.8675L463.157 108.632C494.097 126.496 513.157 159.508 513.157 195.235V354.765C513.157 390.492 494.097 423.504 463.157 441.368L325 521.133C294.06 538.996 255.94 538.996 225 521.133L86.843 441.368C55.9029 423.504 36.843 390.492 36.843 354.765V195.235C36.843 159.508 55.9029 126.496 86.843 108.632L225 28.8675Z",
				fill: "var(--foreground)",
			},
			{
				d: "M279 467V328.524C279 291.432 299.531 257.387 332.337 240.079L450 178",
				stroke: "var(--popover)",
				strokeWidth: 25,
				strokeLinecap: "round",
			},
		],
	},
	slack: {
		viewBox: "0 0 24 24",
		paths: [
			{
				fill: "#E01E5A",
				d: "M5.042 15.165a2.528 2.528 0 0 1-2.52 2.523A2.528 2.528 0 0 1 0 15.165a2.527 2.527 0 0 1 2.522-2.52h2.52v2.52z",
			},
			{
				fill: "#E01E5A",
				d: "M6.313 15.165a2.527 2.527 0 0 1 2.521-2.52 2.527 2.527 0 0 1 2.521 2.52v6.313A2.528 2.528 0 0 1 8.834 24a2.528 2.528 0 0 1-2.521-2.522v-6.313z",
			},
			{
				fill: "#36C5F0",
				d: "M8.834 5.042a2.528 2.528 0 0 1-2.521-2.52A2.528 2.528 0 0 1 8.834 0a2.528 2.528 0 0 1 2.521 2.522v2.52H8.834z",
			},
			{
				fill: "#36C5F0",
				d: "M8.834 6.313a2.528 2.528 0 0 1 2.521 2.521 2.528 2.528 0 0 1-2.521 2.521H2.522A2.528 2.528 0 0 1 0 8.834a2.528 2.528 0 0 1 2.522-2.521h6.312z",
			},
			{
				fill: "#2EB67D",
				d: "M18.956 8.834a2.528 2.528 0 0 1 2.522-2.521A2.528 2.528 0 0 1 24 8.834a2.528 2.528 0 0 1-2.522 2.521h-2.522V8.834z",
			},
			{
				fill: "#2EB67D",
				d: "M17.688 8.834a2.528 2.528 0 0 1-2.523 2.521 2.527 2.527 0 0 1-2.52-2.521V2.522A2.527 2.527 0 0 1 15.165 0a2.528 2.528 0 0 1 2.523 2.522v6.312z",
			},
			{
				fill: "#ECB22E",
				d: "M15.165 18.956a2.528 2.528 0 0 1 2.523 2.522A2.528 2.528 0 0 1 15.165 24a2.527 2.527 0 0 1-2.52-2.522v-2.522h2.52z",
			},
			{
				fill: "#ECB22E",
				d: "M15.165 17.688a2.527 2.527 0 0 1-2.52-2.523 2.526 2.526 0 0 1 2.52-2.52h6.313A2.527 2.527 0 0 1 24 15.165a2.528 2.528 0 0 1-2.522 2.523h-6.313z",
			},
		],
	},
};
