import type {
	Bot,
	BotVisibility,
	NotificationSettings,
	ProjectVisibility,
	Workspace,
} from "@sugabots/contracts";
import { Link, useMatchRoute, useParams } from "@tanstack/react-router";
import { Bell, ChevronRightIcon, Lock, MoreHorizontal, Plus, User, Users } from "lucide-react";
import type { ReactElement, ReactNode } from "react";
import { findBot, ownAssistants, useBots } from "@/lib/bots.ts";
import { useAttentionCounts, useAttentionMarks } from "@/lib/chats.ts";
import { useFolded } from "@/lib/folded.ts";
import { approvalsLink, botsLink, projectsLink } from "@/lib/links.ts";
import { useNotificationSettings } from "@/lib/notifications.ts";
import { useOpenSettings } from "@/lib/open-settings.ts";
import { OWNER_PAGE_NAMES } from "@/lib/owner-pages.ts";
import { findProject, useProjects } from "@/lib/projects.ts";
import type { ResourceOwner } from "@/lib/resource-owner.tsx";
import { useSession, useSignOut } from "@/lib/session.ts";
import { useWorkspace, useWorkspaces } from "@/lib/workspace.ts";
import { AccountMenu } from "@/shell/AccountMenu.tsx";
import { ApprovalsBadge } from "@/shell/ApprovalsBadge.tsx";
import { IconRail } from "@/shell/IconRail.tsx";
import { useNewBot } from "@/shell/NewBot.tsx";
import { useNewProject } from "@/shell/NewProject.tsx";
import { OwnerSidebar, type OwnerSidebarPage } from "@/shell/OwnerSidebar.tsx";
import { SearchRow } from "@/shell/SearchDialog.tsx";
import { type BotStanding, SidebarBot } from "@/shell/SidebarBot.tsx";
import { type ProjectWithAttention, SidebarProject } from "@/shell/SidebarProject.tsx";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "@/ui/primitives/collapsible.tsx";
import {
	SidebarContent,
	SidebarFooter,
	Sidebar as SidebarFrame,
	SidebarGroup,
	SidebarGroupAction,
	SidebarGroupLabel,
	SidebarHeader,
	SidebarMenu,
	SidebarMenuButton,
	SidebarMenuItem,
	SidebarMenuSub,
} from "@/ui/primitives/sidebar.tsx";

const WORKSPACE_PAGES = ["approvals", "projects", "bots"] as const;

/** The workspace page marked as open in the sidebar. */
export type SidebarView = "settings" | (typeof WORKSPACE_PAGES)[number];

/**
 * The column down the left. While the address is one of a bot's or a
 * project's pages (the bot or project itself, a chat, its files or its
 * automations), the workspace narrowed to `IconRail` at the far left, and
 * beside it that bot's or project's own sidebar, `OwnerSidebar`. Everywhere
 * else, Search and Approvals sit above the member's Personal Assistants,
 * projects and pinned bots, with the account menu at the foot. A phone has
 * `MobileTabBar` and `MobileHome` instead.
 */
export function Sidebar() {
	const { data: projects } = useProjects();
	const { bots } = useBots();
	const assistants = ownAssistants(bots);
	const { attentionMarkOf } = useAttentionMarks();
	const { waitingApprovals } = useAttentionCounts();
	const { data: notificationSettings } = useNotificationSettings();
	const { workspace } = useWorkspace();
	const { data: workspaces } = useWorkspaces();
	const session = useSession();
	const signOut = useSignOut();
	const place = useSidebarPlace();
	const newBot = useNewBot();
	const newProject = useNewProject();
	const assistantStandings = assistants.map((assistant) => ({
		bot: assistant,
		...attentionMarkOf(assistant.defaultProjectId),
	}));
	// In the order the sidebar groups them, so the rail it narrows to keeps that order.
	const projectStandings = inVisibilityOrder(
		(projects ?? []).filter((project) => project.isMember),
		PROJECT_VISIBILITIES,
	).map((project) => ({ project, ...attentionMarkOf(project.id) }));
	const botStandings = inVisibilityOrder(sidebarBots(bots ?? []), BOT_VISIBILITIES).map((bot) => ({
		bot,
		...attentionMarkOf(bot.defaultProjectId),
	}));
	const owner = useOwnerInView(place);
	return (
		<>
			<SidebarView
				waitingApprovals={waitingApprovals}
				assistants={assistantStandings}
				projects={projectStandings}
				bots={botStandings}
				currentProjectSlug={place.projectSlug}
				currentBotAddress={place.botAddress}
				assistantOpen={place.atHome}
				view={place.view}
				workspace={workspace}
				workspaces={workspaces ?? []}
				signedIn={session.member ?? undefined}
				notificationSettings={notificationSettings}
				onSignOut={() => void signOut()}
				onNewBot={newBot.start}
				onNewProject={newProject.start}
				rail={
					owner && (
						<IconRail
							waitingApprovals={waitingApprovals}
							projects={projectStandings}
							assistants={assistantStandings}
							bots={botStandings}
							currentProjectSlug={place.projectSlug}
							currentBotAddress={place.botAddress}
							page={place.newChatOpen ? "newChat" : place.ownerPage}
							footer={
								<SidebarFootControls
									view={place.view}
									workspace={workspace}
									workspaces={workspaces ?? []}
									signedIn={session.member ?? undefined}
									onSignOut={() => void signOut()}
									inRail
								/>
							}
						/>
					)
				}
				focus={
					owner && (
						<OwnerSidebar
							key={"bot" in owner ? owner.bot.id : owner.project.id}
							owner={owner}
							selectedChatId={place.chatId}
							page={place.ownerPage}
							newChatOpen={place.newChatOpen}
						/>
					)
				}
			/>
			{newBot.dialog}
			{newProject.dialog}
		</>
	);
}

/** The bots the sidebar lists, besides Personal Assistants: those the member pinned and may use. */
export function sidebarBots(bots: readonly Bot[]): Bot[] {
	return bots.filter((bot) => bot.pinned && !bot.assistant && bot.permissions.talk);
}

/**
 * The bot or project whose pages the address is on, which the sidebar narrows
 * to beside: a bot the member talks to, or a project they are in. Someone
 * else's personal bot, which an administrator only sees listed, and a project
 * the member has not joined, have none.
 */
function useOwnerInView(place: SidebarPlace): ResourceOwner | undefined {
	const { bots } = useBots();
	const { data: projects } = useProjects();
	const bot = place.botAddress === undefined ? undefined : findBot(bots, place.botAddress);
	if (bot?.permissions.talk) return { bot };
	const project =
		place.projectSlug === undefined ? undefined : findProject(projects, place.projectSlug);
	if (project?.isMember) return { project };
	return undefined;
}

/** Whether a bot's or project's own sidebar is open beside the rail, which needs the wider sidebar. */
export function useNestedSidebarOpen(): boolean {
	return useOwnerInView(useSidebarPlace()) !== undefined;
}

/** Where the address is, as the sidebar marks it. */
interface SidebarPlace {
	/** The project the address is in, if any. */
	projectSlug: string | undefined;
	/** The address of the bot the page is in, if any (`Bot.address`). */
	botAddress: string | undefined;
	/** Which of the bot's or project's own pages is open, if one is. */
	ownerPage: OwnerSidebarPage;
	/** Whether the workspace's home is open, which is the oldest Personal Assistant's page. */
	atHome: boolean;
	/** The chat open, if one is. */
	chatId: string | undefined;
	/** Whether the bot's or project's new chat page is open. */
	newChatOpen: boolean;
	view: SidebarView | undefined;
}

function useSidebarPlace(): SidebarPlace {
	const matchRoute = useMatchRoute();
	const { project, bot, chat } = useParams({ strict: false });
	const settingsOpen = useOpenSettings() !== undefined;
	return {
		projectSlug: project,
		botAddress: bot,
		ownerPage: OWNER_PAGE_NAMES.find(
			(page) =>
				matchRoute({ to: `/$workspace/bots/$bot/${page}`, fuzzy: true }) ||
				matchRoute({ to: `/$workspace/projects/$project/${page}`, fuzzy: true }),
		),
		atHome: Boolean(matchRoute({ to: "/$workspace" })),
		chatId: chat,
		newChatOpen: Boolean(
			matchRoute({ to: "/$workspace/bots/$bot/new" }) ||
				matchRoute({ to: "/$workspace/projects/$project/new" }),
		),
		view: settingsOpen
			? "settings"
			: WORKSPACE_PAGES.find((page) =>
					matchRoute({ to: `/$workspace/${page}`, fuzzy: page === "approvals" }),
				),
	};
}

export function SidebarView({
	waitingApprovals,
	assistants = [],
	projects,
	bots,
	currentProjectSlug,
	currentBotAddress,
	assistantOpen = false,
	view,
	workspace,
	workspaces = [],
	signedIn,
	notificationSettings,
	onSignOut,
	onNewBot,
	onNewProject,
	rail,
	focus,
}: {
	/** Workspace approvals the member can answer, even outside the projects listed here. */
	waitingApprovals: number;
	/** The viewer's Personal Assistants, oldest first, with how each stands. */
	assistants?: readonly BotStanding[];
	/** The projects the viewer is in, with how each stands. */
	projects: readonly ProjectWithAttention[];
	/** The bots the viewer pinned, with how each stands. */
	bots: readonly BotStanding[];
	/** The project the page open is in, while it is in one. */
	currentProjectSlug?: string;
	/** The address of the bot the page open is about, while it is about one (`Bot.address`). */
	currentBotAddress?: string;
	/** Whether the oldest Personal Assistant's page is open as the workspace's home. */
	assistantOpen?: boolean;
	view: SidebarView | undefined;
	workspace?: Workspace;
	/** Every workspace the viewer belongs to, which your menu offers to switch to. */
	workspaces?: readonly Workspace[];
	signedIn?: { name: string; email: string; image?: string | null };
	/** What the viewer is notified about, once loaded, which a project's menu changes. */
	notificationSettings?: NotificationSettings;
	onSignOut: () => void;
	/** Absent when the viewer may not make a bot. */
	onNewBot?: () => void;
	/** Absent when the viewer may not make a project. */
	onNewProject?: () => void;
	/** At the far left, before it, as the workspace narrows to on a bot's or a project's pages. */
	rail?: ReactNode;
	/** Shown in place of the projects and bots, as a bot's or project's own sidebar is on its pages. */
	focus?: ReactNode;
}) {
	if (focus) {
		return (
			// shadcn's nested sidebars (its sidebar-09 block): the rail, then the bot's or project's own.
			// Its panel, folded, is as wide as the rail. Filling its panel, which sets its width.
			<SidebarFrame
				collapsible="none"
				role="navigation"
				aria-label="Sidebar"
				className="w-full flex-row overflow-hidden"
			>
				{rail}
				{focus}
			</SidebarFrame>
		);
	}
	return (
		// A landmark, as the stock sidebar draws plain boxes, so a screen reader can jump to it.
		// Filling its panel, which sets its width.
		<SidebarFrame collapsible="none" role="navigation" aria-label="Sidebar" className="w-full">
			<SidebarHeader>
				<SidebarMenu className="gap-0.5">
					<SidebarMenuItem>
						<SearchRow />
					</SidebarMenuItem>
					<SidebarMenuItem>
						<SidebarMenuButton
							isActive={view === "approvals"}
							render={<Link {...approvalsLink()} />}
						>
							<Bell />
							<span className="flex-1">Approvals</span>
							<ApprovalsBadge waiting={waitingApprovals} />
						</SidebarMenuButton>
					</SidebarMenuItem>
				</SidebarMenu>
			</SidebarHeader>
			<SidebarContent>
				{/* Personal Assistants always lead, above everything they can help with. */}
				{assistants.length > 0 && (
					<SidebarGroup>
						<SidebarMenu className="gap-0.5">
							{assistants.map((assistant, place) => (
								<SidebarBot
									key={assistant.bot.id}
									standing={assistant}
									selected={
										(assistantOpen && place === 0) || assistant.bot.address === currentBotAddress
									}
									notificationSettings={notificationSettings}
								/>
							))}
						</SidebarMenu>
					</SidebarGroup>
				)}
				<VisibilityGroup
					label="Projects"
					newLabel="New project"
					onNew={onNewProject}
					visibilities={PROJECT_VISIBILITIES}
					entries={projects}
					visibilityOf={({ project }) => project.visibility}
					all={{
						link: <Link {...projectsLink()} activeOptions={{ exact: true }} />,
						label: projects.length === 0 ? "Join a project" : "All projects",
						open: view === "projects",
					}}
				>
					{(projectWithAttention) => (
						<SidebarProject
							key={projectWithAttention.project.id}
							projectWithAttention={projectWithAttention}
							selected={projectWithAttention.project.slug === currentProjectSlug}
							notificationSettings={notificationSettings}
						/>
					)}
				</VisibilityGroup>
				<VisibilityGroup
					label="Bots"
					newLabel="New bot"
					onNew={onNewBot}
					visibilities={BOT_VISIBILITIES}
					entries={bots}
					visibilityOf={({ bot }) => bot.visibility}
					all={{
						link: <Link {...botsLink()} activeOptions={{ exact: true }} />,
						label: "All bots",
						open: view === "bots",
					}}
				>
					{(standing) => (
						<SidebarBot
							key={standing.bot.id}
							sub
							standing={standing}
							selected={standing.bot.address === currentBotAddress}
							notificationSettings={notificationSettings}
						/>
					)}
				</VisibilityGroup>
			</SidebarContent>
			<SidebarFooter>
				<SidebarFootControls
					view={view}
					workspace={workspace}
					workspaces={workspaces}
					signedIn={signedIn}
					onSignOut={onSignOut}
				/>
			</SidebarFooter>
		</SidebarFrame>
	);
}

/**
 * A group of the sidebar, Projects or Bots: its label, the + that makes one, a
 * folding row per visibility with what has it listed under it (a visibility
 * with nothing is left out), then the row to the full directory, as shadcn's
 * sidebar-07 ends a group with "More".
 */
function VisibilityGroup<Entry, Visibility extends string>({
	label,
	newLabel,
	onNew,
	visibilities,
	entries,
	visibilityOf,
	all,
	children,
}: {
	label: string;
	newLabel: string;
	/** Absent when the viewer may not make one. */
	onNew?: () => void;
	visibilities: readonly VisibilityRow<Visibility>[];
	entries: readonly Entry[];
	visibilityOf: (entry: Entry) => Visibility;
	/** The directory's link, matched exactly so a page under it isn't marked as the directory. */
	all: { link: ReactElement; label: string; open: boolean };
	children: (entry: Entry) => ReactNode;
}) {
	const [folded, toggleFolded] = useFolded();
	return (
		<SidebarGroup role="group" aria-label={label}>
			<SidebarGroupLabel>{label}</SidebarGroupLabel>
			{onNew && (
				<SidebarGroupAction title={newLabel} onClick={onNew}>
					<Plus /> <span className="sr-only">{newLabel}</span>
				</SidebarGroupAction>
			)}
			<SidebarMenu>
				{visibilities.map((row) => {
					const listed = entries.filter((entry) => visibilityOf(entry) === row.visibility);
					const foldKey = `${label.toLowerCase()}-${row.visibility}`;
					return (
						listed.length > 0 && (
							<Collapsible
								key={row.visibility}
								open={!folded.has(foldKey)}
								onOpenChange={() => toggleFolded(foldKey)}
								// An expanded list already has this gap below its last row.
								className="group/collapsible data-closed:mb-0.5"
								render={<SidebarMenuItem />}
							>
								<CollapsibleTrigger render={<SidebarMenuButton />}>
									{row.icon}
									<span>{row.title}</span>
									<ChevronRightIcon className="ml-auto transition-transform duration-200 group-data-open/collapsible:rotate-90" />
								</CollapsibleTrigger>
								<CollapsibleContent>
									<SidebarMenuSub className="gap-0.5">{listed.map(children)}</SidebarMenuSub>
								</CollapsibleContent>
							</Collapsible>
						)
					);
				})}
				<SidebarMenuItem>
					<SidebarMenuButton
						render={all.link}
						isActive={all.open}
						className="text-sidebar-foreground/70"
					>
						<MoreHorizontal className="text-sidebar-foreground/70" />
						<span>{all.label}</span>
					</SidebarMenuButton>
				</SidebarMenuItem>
			</SidebarMenu>
		</SidebarGroup>
	);
}

/** You, at the foot of the workspace's sidebar and of the icon rail, with Settings and Help in your menu. */
function SidebarFootControls({
	view,
	workspace,
	workspaces,
	signedIn,
	onSignOut,
	inRail,
}: {
	view: SidebarView | undefined;
	workspace?: Workspace;
	workspaces: readonly Workspace[];
	signedIn?: { name: string; email: string; image?: string | null };
	onSignOut: () => void;
	inRail?: boolean;
}) {
	if (!signedIn || !workspace) return null;
	return (
		<AccountMenu
			signedIn={signedIn}
			current={workspace}
			workspaces={workspaces}
			settingsOpen={view === "settings"}
			onSignOut={onSignOut}
			inRail={inRail}
		/>
	);
}

/** One visibility's folding row in a group, with what has that visibility listed under it. */
interface VisibilityRow<Visibility> {
	visibility: Visibility;
	title: string;
	icon: ReactNode;
}

/** How the Projects group lists projects by visibility: shared first, then private. */
const PROJECT_VISIBILITIES: readonly VisibilityRow<ProjectVisibility>[] = [
	{ visibility: "public", title: "Public", icon: <Users /> },
	{ visibility: "private", title: "Private", icon: <Lock /> },
];

/** How the Bots group lists bots by visibility: shared first, the viewer's own personal bots last. */
const BOT_VISIBILITIES: readonly VisibilityRow<BotVisibility>[] = [
	{ visibility: "public", title: "Public", icon: <Users /> },
	{ visibility: "private", title: "Private", icon: <Lock /> },
	{ visibility: "personal", title: "Personal", icon: <User /> },
];

/** `owners` in the order the sidebar's groups list them, keeping their order within a visibility. */
function inVisibilityOrder<Owner extends { visibility: Visibility }, Visibility>(
	owners: readonly Owner[],
	rows: readonly VisibilityRow<Visibility>[],
): Owner[] {
	return rows.flatMap((row) => owners.filter((owner) => owner.visibility === row.visibility));
}
