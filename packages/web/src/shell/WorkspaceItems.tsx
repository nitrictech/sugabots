import {
	Arrange,
	Bot,
	ChevronDown,
	ChevronRight,
	ChevronUp,
	CircleAlert,
	FolderOpen,
	Plus,
} from "@nitric/suga-icons";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation, useMatchRoute, useParams } from "@tanstack/react-router";
import { cn } from "cn";
import { type ReactElement, type ReactNode, useMemo, useState } from "react";
import { useBots, useModels } from "@/lib/bots.ts";
import { lastMovedAt, needsViewer, projectChatsQuery, useAttentionMarks } from "@/lib/chats.ts";
import { useComputerAccess } from "@/lib/computer-providers.ts";
import { useFolded } from "@/lib/folded.ts";
import { botsLink, PROJECTS_TO_JOIN, projectsLink, settingsSectionLink } from "@/lib/links.ts";
import { formatListTime } from "@/lib/list-time.ts";
import { useMediaQuery } from "@/lib/media.ts";
import { formatCount } from "@/lib/name-list.ts";
import { useNotificationSettings } from "@/lib/notifications.ts";
import { ownerOfProject } from "@/lib/owner-of-project.ts";
import { type OwnerPageName, ownerPages } from "@/lib/owner-pages.ts";
import { useProjects } from "@/lib/projects.ts";
import { readRecentChats, useListedRecentChats } from "@/lib/recent-chats.ts";
import {
	type OwnerPage,
	ownerLink,
	ownerName,
	type ResourceOwner,
	resourcePermissions,
} from "@/lib/resource-owner.tsx";
import { useSession } from "@/lib/session.ts";
import { shortcutKey, useSidebarShortcuts } from "@/lib/sidebar-shortcuts.ts";
import { useWorkspace, useWorkspacePermissions } from "@/lib/workspace.ts";
import { BotAvatar } from "@/shell/Bot.tsx";
import { useNewBot } from "@/shell/NewBot.tsx";
import { useNewProject } from "@/shell/NewProject.tsx";
import { DirectoryGroup, DirectoryRow } from "@/shell/Page.tsx";
import { type PinPosition, usePinReordering } from "@/shell/pin-dragging.ts";
import { ProjectInitial } from "@/shell/SidebarProject.tsx";
import { WorkspaceShortcut } from "@/shell/WorkspaceShortcut.tsx";
import { Alert, AlertDescription, AlertTitle } from "@/ui/primitives/alert.tsx";
import { Badge } from "@/ui/primitives/badge.tsx";
import { Button } from "@/ui/primitives/button.tsx";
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
import { Item } from "@/ui/primitives/item.tsx";
import { Stack } from "@/ui/primitives/layout.tsx";
import {
	SidebarGroup,
	SidebarGroupAction,
	SidebarGroupLabel,
	SidebarMenu,
	SidebarMenuButton,
	SidebarMenuItem,
} from "@/ui/primitives/sidebar.tsx";
import { Skeleton } from "@/ui/primitives/skeleton.tsx";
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

/** Return directly to a chat from workspace home. Nothing is shown on a first visit. */
export function RecentChats({ limit }: { limit: number }) {
	const memberId = useSession().user?.id;
	const workspaceId = useWorkspace().workspace?.id;
	const projects = useProjects();
	const bots = useBots();
	const recent = useMemo(
		() => (memberId && workspaceId ? readRecentChats(memberId, workspaceId) : []),
		[memberId, workspaceId],
	);
	const { rows, pending, retry } = useListedRecentChats(
		workspaceId,
		recent,
		(projectId) => ownerOfProject(projectId, bots.bots, projects.data),
		limit,
	);
	function retryRecentChats() {
		if (projects.error) void projects.refetch();
		if (bots.error) void bots.refetch();
		retry?.();
	}

	// Keep the space below the list until the next visit if a saved chat is missing.
	const count = rows.length + pending.length + (retry ? 1 : 0);
	const [reserved] = useState(count);
	if (!reserved && !count) return null;
	const now = new Date();
	return (
		<div
			className={!count ? "invisible" : undefined}
			aria-busy={pending.length > 0}
			data-page-loading={!rows.length && pending.length && !retry ? "" : undefined}
		>
			<DirectoryGroup heading="Recent chats">
				{rows.map(({ owner, listed }) => (
					<DirectoryRow
						key={listed.chat.id}
						render={ownerLink(owner, { page: "chat", chatId: listed.chat.id })}
						icon={
							"project" in owner ? (
								<ProjectInitial project={owner.project} size="row" />
							) : (
								<BotAvatar
									color={owner.bot.color}
									eyes={owner.bot.eyes}
									shape={owner.bot.shape}
									size={28}
								/>
							)
						}
						name={<Text className="block truncate">{listed.chat.title}</Text>}
						details={<Text className="block truncate">{ownerName(owner)}</Text>}
						status={
							needsViewer(listed) ? (
								<Badge>Needs you</Badge>
							) : (
								<Text tone="muted" size="xs" className="shrink-0">
									{formatListTime(new Date(lastMovedAt(listed)), now)}
								</Text>
							)
						}
					/>
				))}
				{recent.slice(rows.length, Math.max(reserved, count)).map(({ chatId }, index) => (
					<RecentChatSpace
						key={`space:${chatId}`}
						pending={index < pending.length}
						retry={retry && index === pending.length ? retryRecentChats : undefined}
					/>
				))}
			</DirectoryGroup>
		</div>
	);
}

/** Keep the same two text lines for a pending, failed or removed visit. */
function RecentChatSpace({ pending, retry }: { pending?: boolean; retry?: () => void }) {
	return (
		<li
			aria-hidden={!retry}
			data-page-loading={pending ? "" : undefined}
			className={pending || retry ? undefined : "invisible"}
		>
			<Item size="xs">
				{retry ? (
					<Button variant="ghost" size="sm" onClick={retry}>
						Retry recent chats
					</Button>
				) : (
					<Skeleton className="size-7" />
				)}
				<Stack gap={0.5} className={cn("min-w-0 flex-1", retry && "invisible")}>
					<Text as="div" size="sm">
						<Skeleton className="h-lh w-2/3" />
					</Text>
					<Text as="div" size="xs">
						<Skeleton className="h-lh w-1/3" />
					</Text>
				</Stack>
			</Item>
		</li>
	);
}

function projectIdOf(owner: ResourceOwner) {
	return "project" in owner ? owner.project.id : owner.bot.defaultProjectId;
}

/** A visit can lose a shortcut to a chat, but loading Home or Search mustn't retarget a link under the pointer. */
function useReopenChats(
	memberId: string | undefined,
	workspaceId: string | undefined,
	selected?: ResourceOwner,
) {
	const client = useQueryClient();
	const path = useLocation({ select: (location) => location.pathname });
	const { chat } = useParams({ strict: false });
	function onEntry() {
		const recent = memberId && workspaceId ? readRecentChats(memberId, workspaceId) : [];
		const latest = new Map(recent.toReversed().map(({ projectId, chatId }) => [projectId, chatId]));
		// The open chat isn't remembered until after this render.
		const current = selected && projectIdOf(selected);
		if (current && chat) latest.set(current, chat);
		const known = [...latest].filter(([projectId, chatId]) => {
			const history = client.getQueryData(projectChatsQuery(workspaceId, projectId).queryKey);
			return history?.chats.some(({ chat }) => chat.id === chatId);
		});
		return { path, chat, known };
	}
	const [visit, setVisit] = useState(onEntry);
	if (visit.path !== path || visit.chat !== chat) setVisit(onEntry());
	const histories = useQueries({
		queries: visit.known.map(([projectId]) => ({
			...projectChatsQuery(workspaceId, projectId),
			enabled: false,
		})),
	});
	return new Map(
		visit.known.filter(([, id], index) =>
			histories[index]?.data?.chats.some(({ chat }) => chat.id === id),
		),
	);
}

/** Shared by the workspace column and Home on a phone. A shortcut is listed only once. */
export function WorkspaceItems({
	selected,
	page,
	phone,
	showModelNotice = true,
}: {
	selected?: ResourceOwner;
	page?: "newChat" | OwnerPageName;
	phone?: boolean;
	/** The new chat on desktop Home already offers model setup beside the message. */
	showModelNotice?: boolean;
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
	const memberId = useSession().user?.id;
	const workspaceId = useWorkspace().workspace?.id;
	const reopen = useReopenChats(phone || page ? undefined : memberId, workspaceId, selected);
	// Keep the preview in place as the member changes chats or projects in this workspace.
	const [initialOrder] = useState(() => {
		const recent = memberId && workspaceId ? readRecentChats(memberId, workspaceId) : [];
		return [...new Set(recent.map((chat) => chat.projectId))];
	});
	const canJoin = projects?.some((project) => project.permissions.join) ?? false;
	const joined = (projects ?? [])
		.filter((project) => project.isMember)
		.map((project) => ({ project }));
	const available = (bots ?? []).filter((bot) => bot.permissions.talk).map((bot) => ({ bot }));
	const models = useModels();
	const { manageProviders } = useWorkspacePermissions();
	const noModels = models.data?.models.length === 0 && available.length > 0;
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
		const chatId = reopen.get(projectId);
		if (chatId && resourcePermissions(owner).readHistory) return { page: "chat", chatId };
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
					modelNoticeShown={noModels}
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
		const waiting = more.filter((item) => attentionMarkOf(projectIdOf(item)).needsApproval);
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
							{!open && waiting.length > 0 && (
								<Badge className="ml-auto">{waiting.length} waiting</Badge>
							)}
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
			{noModels && showModelNotice && (
				<SidebarGroup>
					<Alert role="note">
						<CircleAlert />
						<AlertTitle>No models available</AlertTitle>
						<AlertDescription>
							{manageProviders ? (
								<Link {...settingsSectionLink("providers")}>Set up a model</Link>
							) : (
								"Ask a workspace Admin to turn one on."
							)}
						</AlertDescription>
					</Alert>
				</SidebarGroup>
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
