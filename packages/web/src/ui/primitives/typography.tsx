import { cn } from "cn";
import type { ContentProps } from "./content.ts";

const sizes = {
	xs: "text-xs",
	sm: "text-sm",
	base: "text-base",
	lg: "text-lg",
	xl: "text-xl",
	"2xl": "text-2xl",
	"3xl": "text-3xl",
};

const alignments = { start: "text-start", center: "text-center", end: "text-end" };
const weights = { normal: "font-normal", medium: "font-medium", semibold: "font-semibold" };
const tones = {
	foreground: "text-foreground",
	muted: "text-muted-foreground",
	destructive: "text-destructive",
};

type TypographyProps = ContentProps & {
	align?: keyof typeof alignments;
	size?: keyof typeof sizes;
};

/**
 * Use a span for a phrase or a paragraph for prose. Omit type options to inherit them.
 * Paragraphs have no outer margin. Space adjacent paragraphs with Stack.
 * Use Heading for a title, Label for a control and Alert for a page message.
 */
export function Text({
	as: Tag = "span",
	size,
	weight,
	tone,
	align,
	className,
	...props
}: TypographyProps & {
	as?: "span" | "p";
	weight?: keyof typeof weights;
	/** Always explain an error in words when using the destructive tone. */
	tone?: keyof typeof tones;
}) {
	return (
		<Tag
			{...props}
			className={cn(
				size && sizes[size],
				Tag === "p" && "m-0 leading-normal",
				weight && weights[weight],
				tone && tones[tone],
				align && alignments[align],
				className,
			)}
		/>
	);
}

/**
 * Name a page or section. Choose the level from the document outline independently of size.
 * A section under the page title has level 2. Use its heading ID to name the section with
 * aria-labelledby. Use Text for emphasis and keep the title supplied by a dialog or card.
 */
export function Heading({
	level,
	size = "xl",
	align,
	className,
	...props
}: TypographyProps & { level: 1 | 2 | 3 | 4 | 5 | 6 }) {
	const Tag = `h${level}` as const;
	return (
		<Tag
			{...props}
			className={cn(
				"m-0 font-semibold",
				sizes[size],
				"leading-tight tracking-tight",
				align && alignments[align],
				className,
			)}
		/>
	);
}
