import { ChevronRight } from "@nitric/suga-icons";
import type { ReactNode } from "react";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "@/ui/primitives/collapsible.tsx";
import { SectionLabel } from "@/ui/primitives/section-label.tsx";

/**
 * A sidebar's list under a quiet heading that folds it away: the heading's
 * `icon` and `title`, how many it holds, and `action` at its end while the
 * heading is pointed at. `locked` keeps it open, as a search does, which shows
 * all it found.
 */
export function FoldSection({
	title,
	icon,
	count,
	action,
	open,
	onOpenChange,
	locked = false,
	role = "region",
	children,
}: {
	title: string;
	icon?: ReactNode;
	count?: number;
	action?: ReactNode;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	locked?: boolean;
	/** A group where a page beside the sidebar may have a region of the same name. */
	role?: "region" | "group";
	children: ReactNode;
}) {
	return (
		<Collapsible
			role={role}
			aria-label={title}
			open={open || locked}
			onOpenChange={onOpenChange}
			disabled={locked}
			className="flex flex-col gap-px"
		>
			<div className="group/section flex h-8 items-center pr-1.5">
				{/* A step stronger than other section labels, to read on the sidebar's fill in the light theme. */}
				<SectionLabel headingLevel={2} className="flex min-w-0 flex-1 text-muted-foreground">
					<CollapsibleTrigger className="focus-ring flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded-sm pl-2 text-left transition-colors hover:text-foreground [&_svg]:size-3.5 [&_svg]:shrink-0">
						{icon}
						<span className="min-w-0 truncate">{title}</span>
						{!locked && (
							<ChevronRight
								aria-hidden
								className="transition-transform in-data-panel-open:rotate-90 motion-reduce:transition-none"
							/>
						)}
						{count !== undefined && <span className="ml-auto tabular-nums">{count}</span>}
					</CollapsibleTrigger>
				</SectionLabel>
				{action && (
					<span className="flex items-center opacity-0 transition-opacity group-hover/section:opacity-100 group-has-focus-visible/section:opacity-100 [@media(hover:none)]:opacity-100">
						{action}
					</span>
				)}
			</div>
			<CollapsibleContent className="flex flex-col gap-px">{children}</CollapsibleContent>
		</Collapsible>
	);
}
