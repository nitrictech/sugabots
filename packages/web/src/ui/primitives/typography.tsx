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
	warning: "text-warning",
	destructive: "text-destructive",
};

type TypographyProps = ContentProps & {
	align?: keyof typeof alignments;
	size?: keyof typeof sizes;
};

const lineHeights = { auto: "", normal: "leading-normal", relaxed: "leading-relaxed" };

/**
 * Use a span for a phrase, a paragraph for prose, a div for mixed content or a legend
 * inside a fieldset. Omit type options to inherit them. Paragraphs have no outer margin.
 * Space adjacent paragraphs with Stack. Use Heading for a title, Label for a control
 * and Alert for a page message.
 */
export function Text({
	as: Tag = "span",
	leading = Tag === "p" ? "normal" : "auto",
	size,
	weight,
	tabularNumbers,
	tone,
	align,
	className,
	...props
}: TypographyProps & {
	as?: "span" | "p" | "div" | "legend";
	/** Auto uses the line height of the chosen size. Paragraphs default to normal. */
	leading?: keyof typeof lineHeights;
	weight?: keyof typeof weights;
	/** Use for changing counts, timers, and numeric columns where digits should stay aligned. */
	tabularNumbers?: boolean;
	/** Always explain an error in words when using the destructive tone. */
	tone?: keyof typeof tones;
}) {
	return (
		<Tag
			{...props}
			className={cn(
				size && sizes[size],
				Tag === "p" && "m-0",
				lineHeights[leading],
				weight && weights[weight],
				tabularNumbers && "tabular-nums",
				tone && tones[tone],
				align && alignments[align],
				className,
			)}
		/>
	);
}

/** Ancestor links and the current heading share one type style. */
export const breadcrumbText =
	"font-semibold text-sm md:tracking-tight max-md:text-center max-md:text-base";

const headings = {
	default: "font-semibold text-xl leading-tight tracking-tight",
	page: "font-semibold text-lg tracking-tight max-md:text-3xl",
	subpage: "font-semibold text-lg md:tracking-tight max-md:text-center max-md:text-base",
	breadcrumb: breadcrumbText,
	// When the trail only fits at lg, a tablet shows the title beside Back.
	wideBreadcrumb: cn(breadcrumbText, "md:max-lg:text-lg md:max-lg:leading-8"),
	// Align a title with a standard 32px control, including when it wraps.
	toolbar: "font-semibold text-lg leading-8 tracking-tight text-foreground",
	section: "font-semibold text-sm leading-tight tracking-tight",
	label: "font-medium text-xs text-muted-foreground",
} as const;

/**
 * Name a page or section. Choose the level from the document outline independently of size.
 * A section under the page title has level 2. Use its heading ID to name the section with
 * aria-labelledby. Use Text for emphasis and keep the title supplied by a dialog or card.
 */
export function Heading({
	level,
	variant = "default",
	size,
	align,
	className,
	...props
}: TypographyProps & {
	level: 1 | 2 | 3 | 4 | 5 | 6;
	/**
	 * Use page for a tab and subpage for a page with Back. On a phone, page grows
	 * and subpage centers between the controls. Use breadcrumb beside ancestor links
	 * and toolbar to align a standalone title with actions.
	 * Use section for peer groups of content, such as Routines and Triggers.
	 * Use label for a quieter group within a section, such as suggested models.
	 */
	variant?: keyof typeof headings;
}) {
	const Tag = `h${level}` as const;
	return (
		<Tag
			{...props}
			className={cn(
				"m-0",
				headings[variant],
				size && sizes[size],
				align && alignments[align],
				className,
			)}
		/>
	);
}
