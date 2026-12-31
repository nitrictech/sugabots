import { Bell, House } from "@nitric/suga-icons";
import type { ApprovalRequest } from "@sugabots/contracts";
import { Link, useMatchRoute, useParams } from "@tanstack/react-router";
import { useApprovalToolSource, useAskedIn } from "@/lib/approval-tool-source.ts";
import { findBot, useBots } from "@/lib/bots.ts";
import { useAttentionCounts, useWorkspaceApprovals } from "@/lib/chats.ts";
import { approvalLink, approvalsLink } from "@/lib/links.ts";
import { useOpenSettings } from "@/lib/open-settings.ts";
import { OWNER_PAGE_NAMES } from "@/lib/owner-pages.ts";
import { findProject, useProjects } from "@/lib/projects.ts";
import type { ResourceOwner } from "@/lib/resource-owner.tsx";
import { useSession, useSignOut } from "@/lib/session.ts";
import { useWorkspace, useWorkspaces } from "@/lib/workspace.ts";
import { awaitsApproval } from "@/screens/tool-activity.ts";
import { AccountMenu } from "@/shell/AccountMenu.tsx";
import { ApprovalsBadge } from "@/shell/ApprovalsBadge.tsx";
import { BotAvatar } from "@/shell/Bot.tsx";
import { OwnerSidebar } from "@/shell/OwnerSidebar.tsx";
import { SearchRow } from "@/shell/SearchDialog.tsx";
import { ProjectInitial } from "@/shell/SidebarProject.tsx";
import { DirectoriesMenu, WorkspaceItems } from "@/shell/WorkspaceItems.tsx";
import { Stack } from "@/ui/primitives/layout.tsx";
import { Separator } from "@/ui/primitives/separator.tsx";
import {
	SidebarContent,
	SidebarFooter,
	Sidebar as SidebarFrame,
	SidebarGroup,
	SidebarGroupLabel,
	SidebarHeader,
	SidebarMenu,
	SidebarMenuButton,
	SidebarMenuItem,
	SidebarSeparator,
} from "@/ui/primitives/sidebar.tsx";
import { Text } from "@/ui/primitives/typography.tsx";

/** Workspace shortcuts stay put while a second column follows the current project, bot or approvals. */
export function Sidebar({ onFocusPage }: { onFocusPage: () => void }) {
	const { waitingApprovals } = useAttentionCounts();
	const { workspace } = useWorkspace();
	const { data: workspaces } = useWorkspaces();
	const { user } = useSession();
	const signOut = useSignOut();
	const { owner, approvals } = useSidebarTarget();
	const settingsOpen = useOpenSettings() !== undefined;
	const { chat } = useParams({ strict: false });
	const matchRoute = useMatchRoute();
	const home = Boolean(matchRoute({ to: "/$workspace" }));
	const ownerPage = OWNER_PAGE_NAMES.find(
		(page) =>
			matchRoute({ to: `/$workspace/bots/$bot/${page}`, fuzzy: true }) ||
			matchRoute({ to: `/$workspace/projects/$project/${page}`, fuzzy: true }),
	);
	const newChatOpen = Boolean(
		matchRoute({ to: "/$workspace/bots/$bot/new" }) ||
			matchRoute({ to: "/$workspace/projects/$project/new" }),
	);
	// The index also shows a draft, but only an explicit /new carries over to another shortcut.
	const showingDraft =
		newChatOpen ||
		matchRoute({ to: "/$workspace/bots/$bot" }) ||
		matchRoute({ to: "/$workspace/projects/$project" });
	return (
		<SidebarFrame
			collapsible="none"
			role="navigation"
			aria-label="Sidebar"
			className="w-full flex-row overflow-hidden"
		>
			<nav aria-label="Projects and bots" className="flex min-w-0 flex-1 flex-col">
				<Stack className="h-(--shell-header-height) shrink-0">
					<SidebarHeader className="flex-1 justify-center">
						<SidebarMenuButton
							isActive={home}
							render={<Link from="/$workspace" to="." activeOptions={{ exact: true }} />}
						>
							<House />
							Home
						</SidebarMenuButton>
					</SidebarHeader>
					<SidebarSeparator className="md:mx-0" />
				</Stack>
				<SidebarHeader className="my-0.5">
					<SidebarMenu className="gap-1">
						<SidebarMenuItem>
							<SearchRow />
						</SidebarMenuItem>
						<SidebarMenuItem>
							<SidebarMenuButton
								isActive={approvals}
								render={<Link {...approvalsLink()} aria-current={approvals ? "page" : undefined} />}
							>
								<Bell />
								<span className="flex-1">Approvals</span>
								<ApprovalsBadge waiting={waitingApprovals} />
							</SidebarMenuButton>
						</SidebarMenuItem>
						<SidebarMenuItem>
							<DirectoriesMenu />
						</SidebarMenuItem>
					</SidebarMenu>
				</SidebarHeader>
				<SidebarSeparator />
				<SidebarContent>
					<WorkspaceItems
						key={workspace?.id}
						selected={owner}
						showModelNotice={!home}
						page={newChatOpen ? "newChat" : ownerPage}
					/>
				</SidebarContent>
				{user && workspace && (
					<>
						<SidebarSeparator />
						<SidebarFooter>
							<AccountMenu
								signedIn={user}
								current={workspace}
								workspaces={workspaces ?? []}
								settingsOpen={settingsOpen}
								onSignOut={() => void signOut()}
							/>
						</SidebarFooter>
					</>
				)}
			</nav>
			{(owner || approvals) && (
				<>
					<Separator orientation="vertical" />
					<div className="flex min-w-0 flex-1 flex-col">
						{owner && "bot" in owner && !owner.bot.defaultProjectId ? (
							<div className="p-4">
								<Text size="sm" weight="medium" className="block truncate">
									{owner.bot.name}
								</Text>
							</div>
						) : owner ? (
							<OwnerSidebar
								key={"bot" in owner ? owner.bot.id : owner.project.id}
								owner={owner}
								selectedChatId={chat}
								page={ownerPage}
								onFocusDraft={showingDraft ? onFocusPage : undefined}
							/>
						) : (
							<WaitingApprovals />
						)}
					</div>
				</>
			)}
		</SidebarFrame>
	);
}

function WaitingApprovals() {
	const { data, isError, isPending } = useWorkspaceApprovals();
	const { call } = useParams({ strict: false });
	return (
		<SidebarContent>
			<SidebarGroup>
				<SidebarGroupLabel>Waiting on you</SidebarGroupLabel>
				{!data?.waiting.length && (
					<div className="px-2">
						<Text tone="muted">
							{isPending
								? "Loading approvals…"
								: isError
									? "Couldn't load approvals."
									: "No pending approvals"}
						</Text>
					</div>
				)}
				<SidebarMenu>
					{data?.waiting.map((request) => (
						<ApprovalRow
							key={request.call.id}
							request={request}
							selected={request.call.id === call}
						/>
					))}
				</SidebarMenu>
			</SidebarGroup>
		</SidebarContent>
	);
}

function ApprovalRow({ request, selected }: { request: ApprovalRequest; selected: boolean }) {
	const { bot, call } = request;
	const { action } = useApprovalToolSource(request, awaitsApproval(call));
	const { project } = useAskedIn(request);
	return (
		<SidebarMenuItem>
			<SidebarMenuButton
				size="lg"
				isActive={selected}
				render={<Link {...approvalLink(request)} />}
				tooltip={{ children: action, hidden: false }}
			>
				{project ? (
					<ProjectInitial project={project} size="nav" />
				) : (
					<BotAvatar color={bot.color} eyes={bot.eyes} shape={bot.shape} size={24} />
				)}
				<Stack gap={0} className="min-w-0">
					<Text size="xs" tone="muted" className="truncate">
						{request.projectName ?? project?.name ?? bot.name}
					</Text>
					<Text className="truncate">{action}</Text>
				</Stack>
			</SidebarMenuButton>
		</SidebarMenuItem>
	);
}

/** Only joined projects and bots the member can talk to have a second column. */
function useSidebarTarget(): { owner?: ResourceOwner; approvals: boolean } {
	const { project: slug, bot: address } = useParams({ strict: false });
	const { bots } = useBots();
	const { data: projects } = useProjects();
	const matchRoute = useMatchRoute();
	const bot = address === undefined ? undefined : findBot(bots, address);
	if (bot?.permissions.talk) return { owner: { bot }, approvals: false };
	const project = slug === undefined ? undefined : findProject(projects, slug);
	if (project?.isMember) return { owner: { project }, approvals: false };
	return { approvals: !!matchRoute({ to: "/$workspace/approvals", fuzzy: true }) };
}

/** Reserve the chat column even while a bot's personal project is opening. */
export function useNestedSidebarOpen(): boolean {
	const { owner, approvals } = useSidebarTarget();
	return approvals || owner !== undefined;
}
