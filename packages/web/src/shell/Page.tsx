import { cn } from "cn";
import type { ReactNode } from "react";
import { formatAge } from "@/lib/list-time.ts";
import type { ResourceOwner } from "@/lib/resource-owner.tsx";
import { backToOwner, HeaderBack } from "@/screens/ChatHeader.tsx";
import { CrumbSeparator } from "@/shell/BotCrumb.tsx";
import { SidebarToggle } from "@/shell/SidebarToggle.tsx";
import { Separator } from "@/ui/primitives/separator.tsx";
import { Heading, Text } from "@/ui/primitives/typography.tsx";

/**
 * Where a page sits on a phone: one of its tabs, titled large with no Back,
 * or a page of a project's or a bot's, such as its Files, which leads back
 * to the project or the bot, or, `under` its Settings as a project's Members
 * is, back to its Settings.
 */
type PagePlace = { kind: "tab" } | { kind: "owner"; owner: ResourceOwner; under?: "settings" };

/**
 * A page beside the sidebar, such as Approvals: its `PageHeader`, and what it
 * holds scrolling under it. When the body has its own heading, supply a
 * `label` instead of repeating the title in the header.
 */
export function Page({
	title,
	label = title,
	parent,
	place,
	actions,
	children,
}: {
	/** What the page belongs to, before its title in the breadcrumb, such as its bot. */
	parent?: ReactNode;
	place: PagePlace;
	actions?: ReactNode;
	children: ReactNode;
} & ({ title: string; label?: string } | { title?: never; label: string })) {
	return (
		<section aria-label={label} className="flex min-h-0 min-w-0 flex-1 flex-col">
			<PageHeader title={title} parent={parent} place={place} actions={actions} />
			<div className="tab-bar-clearance min-h-0 flex-1 overflow-y-auto">{children}</div>
		</section>
	);
}

export function DirectoryBody({ children }: { children: ReactNode }) {
	return (
		<div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 pt-6 pb-12">{children}</div>
	);
}

/**
 * The title across the top of a page or of a list beside the sidebar, with
 * `actions` at the right: the same in each, so the titles line up. On a
 * phone, a tab's page is titled large, as the tabs' are, and a project's or
 * bot's page has Back to it. From a tablet up, `parent` goes before the title
 * as a breadcrumb, and the header clears the buttons that bring the sidebar
 * back and open search while the sidebar is put away.
 */
export function PageHeader({
	title,
	parent,
	place,
	actions,
}: {
	/** Omit the title when the page names itself in its body. */
	title?: string;
	/** What the page belongs to, before its title as a breadcrumb: "Growth Desk / Files". */
	parent?: ReactNode;
	place: PagePlace;
	actions?: ReactNode;
}) {
	const tab = place.kind === "tab";
	return (
		<header
			className={cn(
				"relative flex h-14 shrink-0 items-center gap-3 pr-4 pb-px pl-4",
				"max-md:h-auto max-md:pt-safe-or-3 max-md:pb-2",
				tab ? "max-md:gap-0.5 max-md:pr-2 max-md:pl-4" : "max-md:gap-2 max-md:px-4",
			)}
		>
			<SidebarToggle />
			{place.kind === "owner" && (
				<HeaderBack
					back={
						place.under === "settings"
							? { to: "ownerSettings", owner: place.owner }
							: backToOwner(place.owner)
					}
				/>
			)}
			{parent && (
				<span className={cn("flex min-w-0 shrink items-center gap-1.5", title && "max-md:hidden")}>
					{parent}
					{title && <CrumbSeparator />}
				</span>
			)}
			{title && (
				<Heading level={1} variant={tab ? "page" : "subpage"} className="min-w-0 flex-1 truncate">
					{title}
				</Heading>
			)}
			{actions}
			{/* With no action, room as wide as one, so the title stays centered. */}
			{title && !tab && !actions && <span aria-hidden className="size-11 shrink-0 md:hidden" />}
			{/* Over the header's last pixel of padding, where a bottom border would sit. */}
			<Separator className="absolute inset-x-0 bottom-0 max-md:hidden" />
		</header>
	);
}

/** When a row's item happened, at its right. */
export function ListTime({ at, className }: { at: string; className?: string }) {
	return (
		<Text size="xs" tone="muted" className={cn("shrink-0", className)}>
			<time dateTime={at}>{formatAge(new Date(at), new Date())}</time>
		</Text>
	);
}
