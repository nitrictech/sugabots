import { cn } from "cn";
import type { ReactNode } from "react";
import { Stack } from "@/ui/primitives/layout.tsx";
import { Surface } from "@/ui/primitives/surface.tsx";
import { Heading, Text } from "@/ui/primitives/typography.tsx";

/**
 * Explain what is missing and how to proceed. Use Alert for a problem alongside working content.
 * The decorative icon, title and explanation sit above the actions. Keep permissions and retries
 * in the screen. Omit actions when the member has no next step.
 */
export function EmptyState({
	title,
	icon,
	page,
	compact = false,
	children,
	actions,
}: {
	/** Name what is missing. The title must make sense without the icon. */
	title: ReactNode;
	/**
	 * A directory uses this title as its page heading, with the primary action below.
	 * Standing in for a whole page: `min`, such as one whose address names
	 * nothing, is held at least 320px tall; `fill` is as tall as the page leaves
	 * above the tabs, so there is nothing to scroll.
	 */
	page?: "min" | "fill" | "directory";
	/** In a small surface such as a sheet: no padding of its own, and its actions as wide as it is. */
	compact?: boolean;
	/** A mark of what would be here, on a tile above the title. */
	icon?: ReactNode;
	/** A brief explanation or the next step. */
	children?: ReactNode;
	/** The buttons or links available to this member, each on its own line. */
	actions?: ReactNode;
}) {
	return (
		<div
			className={cn(
				"grid place-items-center",
				page === "directory" && "pb-6",
				!compact && (page === "fill" ? "h-above-tab-bar" : "flex-1"),
				page === "min" && "min-h-80",
			)}
		>
			<Stack
				gap={2.5}
				align="center"
				className={cn(
					"max-w-96 text-center",
					compact ? "mt-2 w-full" : page === "fill" ? "mx-6 mt-6 mb-24" : "m-6",
				)}
			>
				{icon && (
					<Surface
						aria-hidden
						variant="card"
						className="mb-3.5 grid size-14 place-items-center [&_svg]:size-5"
					>
						<Text tone="muted">{icon}</Text>
					</Surface>
				)}
				{page === "directory" ? (
					<Heading level={1} variant="page" size="base" className="wrap-anywhere">
						{title}
					</Heading>
				) : (
					<Text size="base" weight="semibold" tone="foreground">
						{title}
					</Text>
				)}
				{children !== undefined && (
					<Text as="div" size="xs" tone="muted" leading="relaxed">
						{children}
					</Text>
				)}
				{actions && (
					<Text
						as="div"
						size="xs"
						tone="muted"
						leading="relaxed"
						className={compact ? "mt-3.5 self-stretch" : "mt-0.5"}
					>
						<Stack gap={3} align={compact ? "stretch" : "center"}>
							{actions}
						</Stack>
					</Text>
				)}
			</Stack>
		</div>
	);
}
