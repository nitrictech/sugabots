import type { ReactNode } from "react";
import type { ResourceOwner } from "@/lib/resource-owner.tsx";

/**
 * How big a bot's face is, in the sidebar's rows and on the icon rail alike,
 * in pixels. A project's tile is a little larger, at `ProjectInitial`'s `nav` size.
 */
export const OWNER_MARK_SIZE_PX = 22;

/** What a lock on a bot's face or a project's tile says: only its members see it, or only its creator does. */
export type LockLabel = "Private" | "Personal";

/**
 * The lock a bot or project carries in the sidebar and on the icon rail, if
 * any: Private for a private bot or project, Personal for a personal bot. A
 * Personal Assistant carries none: every one is personal, so on it the lock
 * would say nothing.
 */
export function lockLabel(owner: ResourceOwner): LockLabel | undefined {
	if ("project" in owner) return owner.project.visibility === "private" ? "Private" : undefined;
	const { bot } = owner;
	if (bot.visibility === "private") return "Private";
	if (bot.visibility === "personal" && !bot.assistant) return "Personal";
	return undefined;
}

/** What a bot or project with a lock is, as the glossary names it: Private project, Private bot or Personal bot. */
export function lockDescription(owner: ResourceOwner): string | undefined {
	const lock = lockLabel(owner);
	if (!lock) return undefined;
	return `${lock} ${"project" in owner ? "project" : "bot"}`;
}

/**
 * A bot's face or a project's tile, `children`, in a sidebar row or on the
 * icon rail, with a lock at its bottom-right corner for `lock`. The span's
 * view transition name is the same in the row and on the rail, so opening a
 * bot or a project carries the mark from one to the other; its class,
 * `owner-mark`, is how `view-transitions.css` styles every mark's transition at once. The
 * lock is inside that span, so it travels with the mark rather than waiting
 * for it at the far end. It is hidden from a screen reader: the row or rail
 * item says `lock` after the name.
 */
export function OwnerMark({
	ownerId,
	lock,
	children,
}: {
	ownerId: string;
	lock: LockLabel | undefined;
	children: ReactNode;
}) {
	return (
		<span
			style={{ viewTransitionName: `owner-mark-${ownerId}`, viewTransitionClass: "owner-mark" }}
			className="relative flex shrink-0"
		>
			{children}
			{lock && <LockBadge />}
		</span>
	);
}

/**
 * A filled lock on a disc of the sidebar's colour, which cuts it out of a mark
 * of any colour or shape. Bottom right, because the rail's attention dot has
 * the top right. A unit is half a CSS pixel, so every straight edge, stroked
 * or filled, sits on an even unit to stay sharp at 1x as well as 2x.
 */
function LockBadge() {
	return (
		<svg
			aria-hidden
			width="12"
			height="12"
			viewBox="0 0 24 24"
			className="absolute -right-0.5 -bottom-0.5 text-muted-foreground"
		>
			<circle cx="12" cy="12" r="12" className="fill-sidebar" />
			<path d="M9 12V8a3 3 0 0 1 6 0v4" fill="none" stroke="currentColor" strokeWidth="2" />
			<rect x="6" y="12" width="12" height="8" rx="1.5" fill="currentColor" />
		</svg>
	);
}
