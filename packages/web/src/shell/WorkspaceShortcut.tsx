import { CircleAlert, Dot, Ellipsis, Pin, PinOff } from "@nitric/suga-icons";
import type { LivelyFace } from "@sugabots/avatars";
import type { AttentionMark, NotificationSettings } from "@sugabots/contracts";
import { Link } from "@tanstack/react-router";
import { cn } from "cn";
import { type ReactNode, useEffect, useRef } from "react";
import { formatCount } from "@/lib/name-list.ts";
import { problemsLabel, useOwnerProblems } from "@/lib/owner-pages.ts";
import {
	type OwnerPage,
	ownerLink,
	ownerLinkOptions,
	ownerName,
	type ResourceOwner,
	resourcePermissions,
} from "@/lib/resource-owner.tsx";
import { type SidebarShortcuts, workspacePin } from "@/lib/sidebar-shortcuts.ts";
import { MutedMark, NotificationsContextMenu } from "@/screens/NotificationLevelMenu.tsx";
import { TurnTakingAvatar } from "@/shell/Bot.tsx";
import type { PinPosition } from "@/shell/pin-dragging.ts";
import { ProjectInitial } from "@/shell/SidebarProject.tsx";
import { Badge } from "@/ui/primitives/badge.tsx";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/ui/primitives/dropdown-menu.tsx";
import { IconButton } from "@/ui/primitives/icon-button.tsx";
import { SidebarMenuAction, SidebarMenuButton, SidebarMenuItem } from "@/ui/primitives/sidebar.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/primitives/tooltip.tsx";
import { Text } from "@/ui/primitives/typography.tsx";

/** Pin a project or bot from its directory without leaving the list. */
export function DirectoryPin({
	owner,
	shortcuts,
}: {
	owner: ResourceOwner;
	shortcuts: SidebarShortcuts;
}) {
	const pinned = shortcuts.isPinned(owner);
	return (
		<IconButton
			label={`${pinned ? "Unpin" : "Pin"} ${ownerName(owner)}`}
			size="icon-lg"
			disabled={shortcuts.saving}
			onClick={() => shortcuts.togglePin(owner)}
		>
			{pinned ? <PinOff /> : <Pin />}
		</IconButton>
	);
}

function ShortcutMenu({
	owner,
	shortcuts,
	pin,
	failed,
	phone,
	canHover,
}: {
	owner: ResourceOwner;
	shortcuts: SidebarShortcuts;
	pin?: PinPosition;
	failed: boolean;
	phone?: boolean;
	canHover: boolean;
}) {
	const canOpenSettings = resourcePermissions(owner).openSettings;
	const pinned = shortcuts.isPinned(owner);
	const kind = "project" in owner ? "project" : "bot";
	const label = `Options for ${ownerName(owner)}`;
	return (
		<DropdownMenu>
			<Tooltip>
				<DropdownMenuTrigger
					aria-label={label}
					render={
						<TooltipTrigger
							render={
								<SidebarMenuAction
									showOnHover={canHover && !phone}
									className={cn(
										"right-0.5 w-6 after:-inset-2.5",
										phone ? "mt-0.5" : "-mt-0.5",
										pin?.preview && "invisible",
									)}
								/>
							}
						/>
					}
				>
					<Ellipsis />
				</DropdownMenuTrigger>
				<TooltipContent side="right">{label}</TooltipContent>
			</Tooltip>
			<DropdownMenuContent align="end" className="w-auto">
				<DropdownMenuItem disabled={shortcuts.saving} onClick={() => shortcuts.togglePin(owner)}>
					{pinned ? `Unpin ${kind}` : `Pin ${kind}`}
				</DropdownMenuItem>
				{canOpenSettings && (
					<DropdownMenuItem render={ownerLink(owner, { page: "settings" })}>
						{"project" in owner ? "Project settings" : "Bot settings"}
					</DropdownMenuItem>
				)}
				{failed && (
					<DropdownMenuItem render={ownerLink(owner, { page: "automations" })}>
						View automations
					</DropdownMenuItem>
				)}
				{(pin?.moveUp || pin?.moveDown) && <DropdownMenuSeparator />}
				{pin?.moveUp && (
					<DropdownMenuItem
						className="max-md:min-h-11"
						disabled={shortcuts.saving}
						onClick={pin.moveUp}
					>
						Move up
					</DropdownMenuItem>
				)}
				{pin?.moveDown && (
					<DropdownMenuItem
						className="max-md:min-h-11"
						disabled={shortcuts.saving}
						onClick={pin.moveDown}
					>
						Move down
					</DropdownMenuItem>
				)}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

/** One project or bot in the workspace list, including notification and shortcut controls. */
export function WorkspaceShortcut({
	owner,
	to,
	selected,
	shortcuts,
	pin,
	attention,
	modelNoticeShown,
	notificationSettings,
	phone,
	canHover,
}: {
	owner: ResourceOwner;
	to: OwnerPage;
	selected: boolean;
	shortcuts: SidebarShortcuts;
	pin?: PinPosition;
	attention: AttentionMark;
	modelNoticeShown: boolean;
	notificationSettings?: NotificationSettings;
	phone?: boolean;
	canHover: boolean;
}) {
	const face = useRef<LivelyFace>(null);
	const row = useRef<HTMLLIElement>(null);
	useEffect(() => {
		if (selected) row.current?.scrollIntoView({ block: "nearest" });
	}, [selected]);
	const failed = attention.failedAutomations > 0;
	const problems = useOwnerProblems(owner, failed);
	const problem = modelNoticeShown ? problems.automations : problemsLabel(problems);
	const visibility = visibilityLabel(owner);
	const name = ownerName(owner);
	const label = visibility ? `${name} (${visibility})` : name;
	const hint = [label, attention.needsApproval && "Needs you", problem].filter(Boolean).join(". ");
	const place = workspacePin(owner);
	return (
		<SidebarMenuItem
			ref={row}
			style={pin?.preview}
			className={cn("flex min-w-0 items-center", pin?.preview && "pointer-events-none")}
		>
			<NotificationsContextMenu settings={notificationSettings} place={place}>
				<SidebarMenuButton
					tooltip={{ children: hint, hidden: !!pin?.preview }}
					isActive={selected && !pin?.dragged}
					variant={pin?.dragged ? "outline" : "default"}
					aria-disabled={pin?.dragged || undefined}
					size={phone ? "lg" : "default"}
					className="min-w-0 flex-1"
					render={
						<Link
							{...ownerLinkOptions(owner, to)}
							data-sidebar-shortcut=""
							ref={pin?.dragRef}
							aria-current={selected ? "page" : undefined}
							onPointerEnter={() => face.current?.hop()}
						/>
					}
				>
					{"bot" in owner ? (
						// SidebarMenuButton sizes every SVG as a 16px icon, including the animated face's layers.
						<span className="flex size-6 shrink-0 [&_svg]:size-full!">
							<TurnTakingAvatar bot={owner.bot} size={24} faceRef={face} />
						</span>
					) : (
						<ProjectInitial project={owner.project} size="nav" />
					)}
					<RowName bold={attention.unreadMessages > 0 || attention.needsApproval}>{name}</RowName>
					{visibility && <span className="sr-only">{visibility}</span>}
					<MutedMark settings={notificationSettings} place={place} />
					<RowEnd
						unreadMessages={attention.unreadMessages}
						needsApproval={attention.needsApproval}
						problem={problem}
					/>
				</SidebarMenuButton>
			</NotificationsContextMenu>
			<ShortcutMenu
				owner={owner}
				shortcuts={shortcuts}
				pin={pin}
				failed={failed}
				phone={phone}
				canHover={canHover}
			/>
		</SidebarMenuItem>
	);
}

function RowName({ bold, children }: { bold: boolean; children: ReactNode }) {
	return (
		<Text weight={bold ? "semibold" : undefined} className="min-w-0 truncate">
			{children}
		</Text>
	);
}

/** A bold name signals unread messages. Decisions and problems also have a visible mark. */
function RowEnd({
	unreadMessages,
	needsApproval,
	problem,
}: Pick<AttentionMark, "unreadMessages" | "needsApproval"> & { problem?: string }) {
	if (!unreadMessages && !needsApproval && !problem) return null;
	const unread =
		unreadMessages > 0
			? formatCount(unreadMessages, "unread message", "unread messages")
			: undefined;
	const waiting = needsApproval ? (unread ? `${unread}, needs you` : "Needs you") : unread;
	return (
		<span className="ml-auto flex shrink-0 items-center gap-1.5">
			<span className="sr-only">, {waiting}</span>
			{needsApproval && (
				<Badge aria-hidden>
					<Dot />
				</Badge>
			)}
			{problem && (
				<Text tone="destructive" className="flex shrink-0">
					<CircleAlert aria-hidden={false} role="img" aria-label={problem} />
				</Text>
			)}
		</span>
	);
}

function visibilityLabel(owner: ResourceOwner) {
	if ("project" in owner) return owner.project.visibility === "private" ? "Private" : undefined;
	const { bot } = owner;
	if (bot.visibility === "draft") return "Unpublished";
	if (bot.visibility === "private") return "Restricted";
	if (bot.visibility === "personal" && !bot.assistant) return "Personal";
	return undefined;
}
