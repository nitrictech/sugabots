import type { ReactNode } from "react";
import type { ResourceOwner } from "@/lib/resource-owner.tsx";

/** The size of a bot's face in a sidebar row, in pixels. */
export const OWNER_MARK_SIZE_PX = 22;

/** Personal Assistants have their own section and are always personal. */
export function visibilityLabel(
	owner: ResourceOwner,
): "Private" | "Personal" | "Restricted" | undefined {
	if ("project" in owner) return owner.project.visibility === "private" ? "Private" : undefined;
	const { bot } = owner;
	if (bot.visibility === "private") return "Restricted";
	if (bot.visibility === "personal" && !bot.assistant) return "Personal";
	return undefined;
}

/**
 * A bot's face or a project's tile. The same transition name in the row and
 * on the rail lets the mark move between the two when the sidebar folds.
 */
export function OwnerMark({ ownerId, children }: { ownerId: string; children: ReactNode }) {
	return (
		<span
			style={{ viewTransitionName: `owner-mark-${ownerId}`, viewTransitionClass: "owner-mark" }}
			className="flex shrink-0"
		>
			{children}
		</span>
	);
}
