import type {
	Bot,
	BotVisibility,
	NotificationSettings,
	ProjectVisibility,
	Workspace,
} from "@sugabots/contracts";
import { Link, useMatchRoute, useParams } from "@tanstack/react-router";
import { ChevronRightIcon, Lock, MoreHorizontal, Plus, Settings2, User, Users } from "lucide-react";
import type { ReactNode } from "react";
import { findBot, ownAssistants, useBots } from "@/lib/bots.ts";
import { useAttentionMarks } from "@/lib/chats.ts";
import { useFolded } from "@/lib/folded.ts";
import { botsLink, projectsLink, settingsLink } from "@/lib/links.ts";
import { useNotificationSettings } from "@/lib/notifications.ts";
import { useOpenSettings } from "@/lib/open-settings.ts";
import { OWNER_PAGE_NAMES } from "@/lib/owner-pages.ts";
import { findProject, useProjects } from "@/lib/projects.ts";
import type { ResourceOwner } from "@/lib/resource-owner.tsx";
import { useSession, useSignOut } from "@/lib/session.ts";
import { useWorkspace, useWorkspaces } from "@/lib/workspace.ts";
import { AccountMenu } from "@/shell/AccountMenu.tsx";
import { HelpMenu } from "@/shell/HelpMenu.tsx";
import { IconRail } from "@/shell/IconRail.tsx";
import { useNewBot } from "@/shell/NewBot.tsx";
import { useNewProject } from "@/shell/NewProject.tsx";
import { OwnerSidebar, type OwnerSidebarPage } from "@/shell/OwnerSidebar.tsx";
import { SearchRow } from "@/shell/SearchDialog.tsx";
import { type BotStanding, SidebarBot } from "@/shell/SidebarBot.tsx";
import { type ProjectWithAttention, SidebarProject } from "@/shell/SidebarProject.tsx";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/ui/collapsible.tsx";
import { IconButton } from "@/ui/icon-button.tsx";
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
	SidebarRail,
	useSidebar,
} from "@/ui/sidebar.tsx";

/** What the sidebar shades as open besides a bot or project: settings, or the project directory. */
export type SidebarView = "settings" | "projects";

/**
 * The column down the left. While the address is one of a bot's or a
 * project's pages (the bot or project itself, a chat, its files or its
 * automations), the workspace narrowed to `IconRail` at the far left, and
 * beside it that bot's or project's own sidebar, `OwnerSidebar`. Everywhere
 * else: the member's Personal Assistants, the projects they are in, the bots
 * they pinned, and you, Settings and Help at the foot. Its top is always left
 * clear for the button that puts it away, which sits over it while a chat is
 * open, so what is under it never moves; without `resizable`, its edge does
 * not drag. A phone has `MobileTabBar` and
 * `MobileHome` instead.
 */
export function Sidebar() {
	const { data: projects } = useProjects();
	const { bots } = useBots();
	const assistants = ownAssistants(bots);
	const { attentionMarkOf } = useAttentionMarks();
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
	const projectStandings = inKindOrder(
		(projects ?? []).filter((project) => project.isMember),
		PROJECT_KINDS,
	).map((project) => ({ project, ...attentionMarkOf(project.id) }));
	const botStandings = inKindOrder(sidebarBots(bots ?? []), BOT_KINDS).map((bot) => ({
		bot,
		...attentionMarkOf(bot.defaultProjectId),
	}));
	const owner = useOwnerInView(place);

	return (
		<>
			<SidebarView
				assistants={assistantStandings}
				projects={projectStandings}
				bots={botStandings}
				currentProjectSlug={place.projectSlug}
				currentBotHandle={place.botHandle}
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
							projects={projectStandings}
							assistants={assistantStandings}
							bots={botStandings}
							currentProjectSlug={place.projectSlug}
							currentBotHandle={place.botHandle}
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
	const bot = place.botHandle === undefined ? undefined : findBot(bots, place.botHandle);
	if (bot?.permissions.talk) return { bot };
	const project =
		place.projectSlug === undefined ? undefined : findProject(projects, place.projectSlug);
	if (project?.isMember) return { project };
	return undefined;
}

/** Where the address is, as the sidebar marks it. */
interface SidebarPlace {
	/** The project the address is in, if any. */
	projectSlug: string | undefined;
	/** The bot the address is in, if any. */
	botHandle: string | undefined;
	/** Which of the bot's or project's own pages is open, if one is. */
	ownerPage: OwnerSidebarPage;
	/** Whether the workspace's home is open, which is the oldest Personal Assistant's page. */
	atHome: boolean;
	/** The chat open, if one is. */
	chatId: string | undefined;
	view: SidebarView | undefined;
}

function useSidebarPlace(): SidebarPlace {
	const matchRoute = useMatchRoute();
	const { project, bot, chat } = useParams({ strict: false });
	const settingsOpen = useOpenSettings() !== undefined;
	const view: SidebarView | undefined = settingsOpen
		? "settings"
		: matchRoute({ to: "/$workspace/projects" })
			? "projects"
			: undefined;
	return {
		projectSlug: project,
		botHandle: bot,
		ownerPage: OWNER_PAGE_NAMES.find(
			(page) =>
				matchRoute({ to: `/$workspace/bots/$bot/${page}`, fuzzy: true }) ||
				matchRoute({ to: `/$workspace/projects/$project/${page}`, fuzzy: true }),
		),
		atHome: Boolean(matchRoute({ to: "/$workspace" })),
		chatId: chat,
		view,
	};
}

export function SidebarView({
	assistants = [],
	projects,
	bots,
	currentProjectSlug,
	currentBotHandle,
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
	/** The viewer's Personal Assistants, oldest first, with how each stands. */
	assistants?: readonly BotStanding[];
	/** The projects the viewer is in, with how each stands. */
	projects: readonly ProjectWithAttention[];
	/** The bots the viewer pinned, with how each stands. */
	bots: readonly BotStanding[];
	/** The project the page open is in, while it is in one. */
	currentProjectSlug?: string;
	/** The bot the page open is about, while it is about one. */
	currentBotHandle?: string;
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
	const [folded, toggleFolded] = useFolded();
	const { state } = useSidebar();
	return (
		// A landmark, as the stock sidebar draws plain boxes, so a screen reader can jump to it.
		// Put away, it is off screen, so its links leave the tab order too.
		<SidebarFrame role="navigation" aria-label="Sidebar" inert={state === "collapsed"}>
			{focus ? (
				<div className="flex min-h-0 flex-1">
					{rail}
					<div className="flex min-h-0 min-w-0 flex-1 flex-col">{focus}</div>
				</div>
			) : (
				<>
					<SidebarHeader>
						<SidebarMenu>
							<SidebarMenuItem>
								<SearchRow />
							</SidebarMenuItem>
						</SidebarMenu>
					</SidebarHeader>
					<SidebarContent>
						{/* Personal Assistants always lead, above everything they can help with. */}
						{assistants.length > 0 && (
							<SidebarGroup>
								<SidebarMenu>
									{assistants.map((assistant, place) => (
										<SidebarBot
											key={assistant.bot.id}
											standing={assistant}
											selected={
												(assistantOpen && place === 0) || assistant.bot.handle === currentBotHandle
											}
											notificationSettings={notificationSettings}
										/>
									))}
								</SidebarMenu>
							</SidebarGroup>
						)}
						<SidebarGroup role="group" aria-label="Projects">
							<SidebarGroupLabel>Projects</SidebarGroupLabel>
							{onNewProject && (
								<SidebarGroupAction title="New project" onClick={onNewProject}>
									<Plus /> <span className="sr-only">New project</span>
								</SidebarGroupAction>
							)}
							<SidebarMenu>
								{PROJECT_KINDS.map((kind) => {
									const ofKind = projects.filter(
										({ project }) => project.visibility === kind.visibility,
									);
									const foldKey = `projects-${kind.visibility}`;
									return (
										ofKind.length > 0 && (
											<Kind
												key={kind.visibility}
												kind={kind}
												open={!folded.has(foldKey)}
												onOpenChange={() => toggleFolded(foldKey)}
											>
												{ofKind.map((projectWithAttention) => (
													<SidebarProject
														key={projectWithAttention.project.id}
														sub
														projectWithAttention={projectWithAttention}
														selected={projectWithAttention.project.slug === currentProjectSlug}
														notificationSettings={notificationSettings}
													/>
												))}
											</Kind>
										)
									);
								})}
								<SidebarMenuItem>
									<SidebarMenuButton
										render={
											<Link
												{...projectsLink()}
												aria-current={view === "projects" ? "page" : undefined}
											/>
										}
										isActive={view === "projects"}
										className="text-sidebar-foreground/70"
									>
										<MoreHorizontal className="text-sidebar-foreground/70" />
										<span>{projects.length === 0 ? "Join a project" : "All projects"}</span>
									</SidebarMenuButton>
								</SidebarMenuItem>
							</SidebarMenu>
						</SidebarGroup>
						<SidebarGroup role="group" aria-label="Bots">
							<SidebarGroupLabel>Bots</SidebarGroupLabel>
							{onNewBot && (
								<SidebarGroupAction title="New bot" onClick={onNewBot}>
									<Plus /> <span className="sr-only">New bot</span>
								</SidebarGroupAction>
							)}
							<SidebarMenu>
								{BOT_KINDS.map((kind) => {
									const ofKind = bots.filter(({ bot }) => bot.visibility === kind.visibility);
									const foldKey = `bots-${kind.visibility}`;
									return (
										ofKind.length > 0 && (
											<Kind
												key={kind.visibility}
												kind={kind}
												open={!folded.has(foldKey)}
												onOpenChange={() => toggleFolded(foldKey)}
											>
												{ofKind.map((standing) => (
													<SidebarBot
														key={standing.bot.id}
														sub
														standing={standing}
														selected={standing.bot.handle === currentBotHandle}
														notificationSettings={notificationSettings}
													/>
												))}
											</Kind>
										)
									);
								})}
								<SidebarMenuItem>
									<SidebarMenuButton
										render={<Link {...botsLink()} />}
										className="text-sidebar-foreground/70"
									>
										<MoreHorizontal className="text-sidebar-foreground/70" />
										<span>All bots</span>
									</SidebarMenuButton>
								</SidebarMenuItem>
							</SidebarMenu>
						</SidebarGroup>
					</SidebarContent>
				</>
			)}
			<SidebarFooter>
				<div className="flex items-center gap-1.5">
					{signedIn && workspace ? (
						<AccountMenu
							signedIn={signedIn}
							current={workspace}
							workspaces={workspaces}
							onSignOut={onSignOut}
						/>
					) : (
						<span className="flex-1" />
					)}
					{workspace && (
						<IconButton
							label="Settings"
							side="top"
							aria-current={view === "settings" ? "page" : undefined}
							shape="square"
							render={<Link {...settingsLink()} />}
							className="size-7 text-muted-foreground [&_svg]:size-4"
						>
							<Settings2 size={16} strokeWidth={1.75} />
						</IconButton>
					)}
					<HelpMenu />
				</div>
			</SidebarFooter>
			<SidebarRail />
		</SidebarFrame>
	);
}

/** A kind of bot or project, as a group's row that its bots or projects are listed under. */
interface KindOfOwner<Visibility> {
	visibility: Visibility;
	title: string;
	icon: ReactNode;
}

/** The kinds of project the Projects group lists, in order: shared first, then private. */
const PROJECT_KINDS: readonly KindOfOwner<ProjectVisibility>[] = [
	{ visibility: "public", title: "Public", icon: <Users /> },
	{ visibility: "private", title: "Private", icon: <Lock /> },
];

/** The kinds of bot the Bots group lists, in order: shared first, the viewer's own personal bots last. */
const BOT_KINDS: readonly KindOfOwner<BotVisibility>[] = [
	{ visibility: "public", title: "Public", icon: <Users /> },
	{ visibility: "private", title: "Private", icon: <Lock /> },
	{ visibility: "personal", title: "Personal", icon: <User /> },
];

/** `owners` ordered by their kind, as the sidebar lists them, keeping their order within a kind. */
function inKindOrder<Owner extends { visibility: Visibility }, Visibility>(
	owners: readonly Owner[],
	kinds: readonly KindOfOwner<Visibility>[],
): Owner[] {
	return kinds.flatMap((kind) => owners.filter((owner) => owner.visibility === kind.visibility));
}

/** A kind's row, which folds away the bots or projects listed under it, as shadcn's sidebar-07 nests a menu. */
function Kind({
	kind,
	open,
	onOpenChange,
	children,
}: {
	kind: KindOfOwner<string>;
	open: boolean;
	onOpenChange: () => void;
	children: ReactNode;
}) {
	return (
		<Collapsible
			open={open}
			onOpenChange={onOpenChange}
			className="group/collapsible"
			render={<SidebarMenuItem />}
		>
			<CollapsibleTrigger render={<SidebarMenuButton tooltip={kind.title} />}>
				{kind.icon}
				<span>{kind.title}</span>
				<ChevronRightIcon className="ml-auto transition-transform duration-200 group-data-open/collapsible:rotate-90" />
			</CollapsibleTrigger>
			<CollapsibleContent>
				<SidebarMenuSub>{children}</SidebarMenuSub>
			</CollapsibleContent>
		</Collapsible>
	);
}
