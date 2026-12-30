import {
	Arrange,
	Bot,
	ChevronDown,
	ChevronRight,
	ChevronUp,
	FolderOpen,
	Plus,
} from "@nitric/suga-icons";
import type { ListedChat } from "@sugabots/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useMatchRoute } from "@tanstack/react-router";
import { cn } from "cn";
import { type ReactElement, type ReactNode, useState } from "react";
import { useBots } from "@/lib/bots.ts";
import { projectChatsKey, useAttentionMarks } from "@/lib/chats.ts";
import { useComputerAccess } from "@/lib/computer-providers.ts";
import { useFolded } from "@/lib/folded.ts";
import { botsLink, PROJECTS_TO_JOIN, projectsLink } from "@/lib/links.ts";
import { useMediaQuery } from "@/lib/media.ts";
import { formatCount } from "@/lib/name-list.ts";
import { useNotificationSettings } from "@/lib/notifications.ts";
import { type OwnerPageName, ownerPages } from "@/lib/owner-pages.ts";
import { useProjects } from "@/lib/projects.ts";
import { readRecentChats } from "@/lib/recent-chats.ts";
import type { OwnerPage, ResourceOwner } from "@/lib/resource-owner.tsx";
import { useSession } from "@/lib/session.ts";
import { shortcutKey, useSidebarShortcuts } from "@/lib/sidebar-shortcuts.ts";
import { useWorkspace } from "@/lib/workspace.ts";
import { useNewBot } from "@/shell/NewBot.tsx";
import { useNewProject } from "@/shell/NewProject.tsx";
import { type PinPosition, usePinReordering } from "@/shell/pin-dragging.ts";
import { WorkspaceShortcut } from "@/shell/WorkspaceShortcut.tsx";
import { Alert, AlertTitle } from "@/ui/primitives/alert.tsx";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "@/ui/primitives/collapsible.tsx";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@/ui/primitives/dropdown-menu.tsx";
import {
	SidebarGroup,
	SidebarGroupAction,
	SidebarGroupLabel,
	SidebarMenu,
	SidebarMenuButton,
	SidebarMenuItem,
} from "@/ui/primitives/sidebar.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/primitives/tooltip.tsx";
import { Text } from "@/ui/primitives/typography.tsx";

const SHORTCUT_PREVIEW = 3;

/** Browse both directories from the workspace sidebar or the Home header on a phone. */
export function DirectoriesMenu({ phone = false }: { phone?: boolean }) {
	const matchRoute = useMatchRoute();
	const directoryOpen = Boolean(
		matchRoute({ to: "/$workspace/projects" }) || matchRoute({ to: "/$workspace/bots" }),
	);
	return (
		<DropdownMenu>
			<DropdownMenuTrigger
				openOnHover
				// Finishing the previous menu's close animation can cancel a pending hover after navigation.
				delay={directoryOpen ? 0 : undefined}
				render={
					<SidebarMenuButton
						isActive={directoryOpen}
						size={phone ? "lg" : "default"}
						className="max-md:w-auto"
					/>
				}
			>
				<Arrange />
				<span>More</span>
			</DropdownMenuTrigger>
			<DropdownMenuContent
				side={phone ? "bottom" : "right"}
				align={phone ? "end" : "start"}
				className="w-auto min-w-40"
			>
				<DropdownMenuItem
					className="max-md:min-h-11"
					render={<Link {...projectsLink()} activeOptions={{ exact: true }} />}
				>
					<FolderOpen />
					Projects
				</DropdownMenuItem>
				<DropdownMenuItem
					className="max-md:min-h-11"
					render={<Link {...botsLink()} activeOptions={{ exact: true }} />}
				>
					<Bot />
					Bots
				</DropdownMenuItem>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

function projectIdOf(owner: ResourceOwner) {
	return "project" in owner ? owner.project.id : owner.bot.defaultProjectId;
}

/** Shared by the workspace column and Home on a phone. A shortcut is listed only once. */
export function WorkspaceItems({
	selected,
	page,
	phone,
}: {
	selected?: ResourceOwner;
	page?: "newChat" | OwnerPageName;
	phone?: boolean;
}) {
	const shortcuts = useSidebarShortcuts();
	const { data: projects } = useProjects();
	const { bots } = useBots();
	const { attentionMarkOf } = useAttentionMarks();
	const { data: notificationSettings } = useNotificationSettings();
	const computersOn = useComputerAccess().data?.enabled === true;
	const canHover = useMediaQuery("(hover: hover)");
	const newBot = useNewBot();
	const newProject = useNewProject();
	const [folded, toggleFolded] = useFolded();
	const [expanded, setExpanded] = useState({ projects: false, bots: false });
	const client = useQueryClient();
	const memberId = useSession().user?.id;
	const workspaceId = useWorkspace().workspace?.id;
	const recent = memberId && workspaceId ? readRecentChats(memberId, workspaceId) : [];
	// Keep the preview in place as the member changes chats or projects in this workspace.
	const [initialOrder] = useState(() => [...new Set(recent.map((chat) => chat.projectId))]);
	const canJoin = projects?.some((project) => project.permissions.join) ?? false;
	const joined = (projects ?? [])
		.filter((project) => project.isMember)
		.map((project) => ({ project }));
	const available = (bots ?? []).filter((bot) => bot.permissions.talk).map((bot) => ({ bot }));
	const isSelected = (item: ResourceOwner) =>
		!!selected && shortcutKey(item) === shortcutKey(selected);
	const pinned = shortcuts.pinnedItems([...joined, ...available]);
	const pins = usePinReordering({ pinned, shortcuts, phone });

	function recentRank(owner: ResourceOwner) {
		const projectId = projectIdOf(owner);
		const rank = projectId ? initialOrder.indexOf(projectId) : -1;
		return rank === -1 ? initialOrder.length : rank;
	}

	function destination(owner: ResourceOwner, projectId: string | null): OwnerPage {
		if (phone || !projectId) return { page: "home" };
		if (page === "newChat") return { page };
		if (page)
			return (
				ownerPages(owner, { computersOn }).find(({ to }) => to.page === page)?.to ?? {
					page: "home",
				}
			);
		// Reopen a known chat without loading every project's history, or linking to a removed chat.
		const last = recent.find((chat) => chat.projectId === projectId);
		const history = client.getQueryData<{ chats: readonly ListedChat[] }>(
			projectChatsKey(workspaceId, projectId),
		);
		if (last && history?.chats.some(({ chat }) => chat.id === last.chatId))
			return { page: "chat", chatId: last.chatId };
		return { page: "home" };
	}

	function rows(items: readonly ResourceOwner[], pinAt?: (index: number) => PinPosition) {
		return items.map((owner, index) => {
			const projectId = projectIdOf(owner);
			return (
				<WorkspaceShortcut
					key={shortcutKey(owner)}
					owner={owner}
					to={destination(owner, projectId)}
					selected={isSelected(owner)}
					shortcuts={shortcuts}
					pin={pinAt?.(index)}
					attention={attentionMarkOf(projectId)}
					notificationSettings={notificationSettings}
					phone={phone}
					canHover={canHover}
				/>
			);
		});
	}

	function recentRows(items: ResourceOwner[], kind: "projects" | "bots") {
		const unpinned = items
			.filter((item) => !shortcuts.isPinned(item))
			.sort((a, b) => recentRank(a) - recentRank(b));
		if (unpinned.length === 0) {
			const count = pinned.filter((item) =>
				kind === "bots" ? "bot" in item : "project" in item,
			).length;
			const label =
				kind === "bots"
					? formatCount(count, "bot", "bots")
					: formatCount(count, "project", "projects");
			const empty = kind === "bots" ? "No bots available" : "No projects joined yet";
			return (
				<li className="px-2 py-1">
					<Text size="sm" tone="muted">
						{count > 0 ? `${label} pinned above` : empty}
					</Text>
				</li>
			);
		}
		const open = expanded[kind];
		const first = unpinned.filter(
			(item, index) => index < SHORTCUT_PREVIEW || (!open && isSelected(item)),
		);
		const more = unpinned.filter((item) => !first.includes(item));
		return (
			<>
				{rows(first)}
				{more.length > 0 && (
					<SidebarMenuItem>
						<SidebarMenuButton
							size={phone ? "lg" : "default"}
							aria-expanded={open}
							onClick={() => setExpanded({ ...expanded, [kind]: !open })}
						>
							{open ? <ChevronUp /> : <ChevronDown />}
							<Text tone="muted">{open ? `Show fewer ${kind}` : `Show ${more.length} more`}</Text>
						</SidebarMenuButton>
					</SidebarMenuItem>
				)}
				{open && rows(more)}
			</>
		);
	}

	function group(title: "Pinned" | "Projects" | "Bots", items: ReactNode, action?: ReactNode) {
		const key = `${memberId}:${workspaceId}:${title}`;
		const open = !folded.has(key);
		return (
			<Collapsible open={open} onOpenChange={() => toggleFolded(key)}>
				<SidebarGroup role="group" aria-label={title}>
					<SidebarGroupLabel
						className={cn("gap-1", phone && "min-h-11", action && "mr-9")}
						render={<CollapsibleTrigger />}
					>
						{title}
						{open ? <ChevronDown /> : <ChevronRight />}
					</SidebarGroupLabel>
					{action}
					<CollapsibleContent>
						<SidebarMenu ref={title === "Pinned" ? pins.listRef : undefined} className="gap-1">
							{items}
						</SidebarMenu>
					</CollapsibleContent>
				</SidebarGroup>
			</Collapsible>
		);
	}

	return (
		<>
			{shortcuts.error && (
				<Alert variant="destructive">
					<AlertTitle>{shortcuts.error}</AlertTitle>
				</Alert>
			)}
			{pinned.length > 0 && group("Pinned", rows(pinned, pins.positionAt))}
			{group(
				"Projects",
				projects && recentRows(joined, "projects"),
				projectAction(newProject.start, canJoin),
			)}
			{group(
				"Bots",
				bots && recentRows(available, "bots"),
				newBot.start && addButton("New bot", { onClick: newBot.start }),
			)}
			{newProject.dialog}
			{newBot.dialog}
		</>
	);
}

function addButton(label: string, action: { onClick: () => void } | { render: ReactElement }) {
	return (
		<Tooltip>
			<TooltipTrigger
				render={
					<SidebarGroupAction
						className="top-3 right-2.5 w-6 after:-inset-2.5 max-md:mt-1.5"
						aria-label={label}
						{...action}
					/>
				}
			>
				<Plus />
			</TooltipTrigger>
			<TooltipContent side="right">{label}</TooltipContent>
		</Tooltip>
	);
}

/** Only ask the member to choose when they can both create a project and join one. */
function projectAction(create: (() => void) | undefined, canJoin: boolean) {
	if (!canJoin) return create && addButton("New project", { onClick: create });
	const directory = <Link {...projectsLink()} hash={PROJECTS_TO_JOIN} />;
	if (!create) return addButton("Join a project", { render: directory });
	return (
		<DropdownMenu>
			{addButton("Create or join a project", { render: <DropdownMenuTrigger /> })}
			<DropdownMenuContent align="end" className="w-auto">
				<DropdownMenuItem className="max-md:min-h-11" onClick={create}>
					<Plus />
					New project
				</DropdownMenuItem>
				<DropdownMenuItem className="max-md:min-h-11" render={directory}>
					<FolderOpen />
					Join a project
				</DropdownMenuItem>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
