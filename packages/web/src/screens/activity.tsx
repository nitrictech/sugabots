import { ChevronDown, ChevronRight } from "@nitric/suga-icons";
import { type ReactNode, useState } from "react";
import { Button } from "@/ui/primitives/button.tsx";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "@/ui/primitives/collapsible.tsx";
import { Item } from "@/ui/primitives/item.tsx";

/**
 * A reply's work, a group of steps or a single step. Follow the current work
 * until the member opens or closes this part of the reply themselves.
 */
export function ActivityCollapsible({
	current = false,
	mark,
	summary,
	children,
}: {
	/** Open while the bot works on this part of the reply. */
	current?: boolean;
	/** Identify a tool source beside its calls and their outcomes. */
	mark?: ReactNode;
	/** A thought replaces its preview with a short label when open. */
	summary: ReactNode | ((open: boolean) => ReactNode);
	children: ReactNode;
}) {
	const [toggled, setToggled] = useState<boolean>();
	const open = toggled ?? current;
	const Chevron = open ? ChevronDown : ChevronRight;
	const label = typeof summary === "function" ? summary(open) : summary;
	return (
		<Collapsible open={open} onOpenChange={setToggled} className="min-w-0">
			{mark ? (
				<Item
					size="xs"
					variant={open ? "muted" : "default"}
					render={<CollapsibleTrigger />}
					className="flex-nowrap items-start"
				>
					{mark}
					{label}
					<Chevron aria-hidden className="mt-1 size-4 shrink-0" />
				</Item>
			) : (
				<CollapsibleTrigger
					render={<Button variant="ghost" size="sm" className="max-w-full justify-start" />}
				>
					{label}
					<Chevron aria-hidden data-icon="inline-end" />
				</CollapsibleTrigger>
			)}
			<CollapsibleContent data-slot="activity-collapsible-content" className="mt-1">
				{children}
			</CollapsibleContent>
		</Collapsible>
	);
}
