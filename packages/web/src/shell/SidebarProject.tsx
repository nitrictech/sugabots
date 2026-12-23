import type { Project } from "@sugabots/contracts";
import { cn } from "cn";
import { projectPalettes } from "@/lib/project-looks.ts";
import { initialOf } from "@/ui/primitives/initial.ts";
import { Surface } from "@/ui/primitives/surface.tsx";
import { Text } from "@/ui/primitives/typography.tsx";

export type ProjectMarkSource = Pick<Project, "name" | "color">;

/** How large a project's mark is drawn, from smallest to largest. */
const PROJECT_INITIAL_SIZES = {
	sm: "size-4",
	md: "size-5",
	row: "size-7",
	nav: "size-6",
	lg: "size-11",
	xl: "size-24",
} as const;

const radius = { sm: "sm", md: "sm", row: "sm", nav: "md", lg: "xl", xl: "3xl" } as const;

/** A project as a small square holding its initial, in the project's color. */
export function ProjectInitial({
	project,
	size = "md",
}: {
	/** Only what it is drawn from, so a project not made yet, such as New project's, can be drawn too. */
	project: ProjectMarkSource;
	/**
	 * `sm` is a quieter mark for a row that names its project: the letter in the
	 * project's color on a tint of it. `row` heads a settings row, `nav` is
	 * the sidebar row's, `lg` stands beside the title of the project's own
	 * settings, and `xl` heads a chat's details on a phone.
	 */
	size?: keyof typeof PROJECT_INITIAL_SIZES;
}) {
	const palette = projectPalettes[project.color];
	const text = size === "xl" ? "3xl" : size === "lg" ? "sm" : "xs";
	// The swatch stays bright in both modes, so the letter on it needs the darker color.
	const colors =
		size === "sm"
			? { backgroundColor: palette.tile, color: palette.swatch }
			: {
					backgroundColor: palette.swatch,
					color: "light-dark(var(--foreground), var(--background))",
				};
	return (
		<Surface
			aria-hidden
			radius={radius[size]}
			className={cn("grid shrink-0 overflow-hidden", PROJECT_INITIAL_SIZES[size])}
		>
			<span className="grid place-items-center" style={colors}>
				<Text size={text} weight="semibold">
					{initialOf(project.name)}
				</Text>
			</span>
		</Surface>
	);
}
