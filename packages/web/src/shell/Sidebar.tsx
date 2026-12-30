import { Bell, House } from "@nitric/suga-icons";
import type { ApprovalRequest } from "@sugabots/contracts";
import { Link, useMatchRoute, useParams } from "@tanstack/react-router";
import type { RefObject } from "react";
import { useApprovalToolSource, useAskedIn } from "@/lib/approval-tool-source.ts";
import { findBot, useBots } from "@/lib/bots.ts";
import { useAttentionCounts, useWorkspaceApprovals } from "@/lib/chats.ts";
import { focusComposer } from "@/lib/focus-composer.ts";
import { approvalLink, approvalsLink } from "@/lib/links.ts";
import { useOpenSettings } from "@/lib/open-settings.ts";
import { OWNER_PAGE_NAMES } from "@/lib/owner-pages.ts";
import { findProject, useProjects } from "@/lib/projects.ts";
import { type ResourceOwner, resourceProjectId } from "@/lib/resource-owner.tsx";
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
import { Button } from "@/ui/primitives/button.tsx";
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
	useSidebar,
} from "@/ui/primitives/sidebar.tsx";
import { Text } from "@/ui/primitives/typography.tsx";

/** Move keyboard focus past the workspace shortcuts to the draft or the current page. */
export function SkipNavigation({ page }: { page: RefObject<HTMLElement | null> }) {
	const { openMobile, setOpenMobile } = useSidebar();

	function skipNavigation() {
		if (openMobile) setOpenMobile(false);
		const main = page.current;
		if (!main) return;
		if (!focusComposer(main)) main.focus();
	}

	return (
		<Button className="absolute top-2 left-2 z-50 not-focus:sr-only" onClick={skipNavigation}>
			Skip navigation
		</Button>
	);
}

/** Workspace shortcuts stay put while a second column follows the current project, bot or approvals. */
export function Sidebar() {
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
	return (
		<SidebarFrame
			collapsible="none"
			role="navigation"
			aria-label="Sidebar"
			className="w-full flex-row overflow-hidden"
		>
			<nav aria-label="Projects and bots" className="flex min-w-0 flex-1 flex-col">
				{workspace && (
					<Stack className="h-14 shrink-0">
						<SidebarHeader className="flex-1 justify-center">
							<SidebarMenuButton
								isActive={home}
								tooltip={{ children: `${workspace.name} home`, hidden: false }}
								render={
									<Link
										from="/$workspace"
										to="."
										activeOptions={{ exact: true }}
										aria-label={`${workspace.name} home`}
									/>
								}
							>
								<House />
								<Text weight="semibold" className="min-w-0 truncate">
									{workspace.name}
								</Text>
							</SidebarMenuButton>
						</SidebarHeader>
						<SidebarSeparator className="mx-0" />
					</Stack>
				)}
				<SidebarHeader>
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
						{owner ? (
							<OwnerSidebar
								key={resourceProjectId(owner)}
								owner={owner}
								selectedChatId={chat}
								page={ownerPage}
								newChatOpen={newChatOpen}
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
	if (bot?.permissions.talk && bot.defaultProjectId) return { owner: { bot }, approvals: false };
	const project = slug === undefined ? undefined : findProject(projects, slug);
	if (project?.isMember) return { owner: { project }, approvals: false };
	return { approvals: !!matchRoute({ to: "/$workspace/approvals", fuzzy: true }) };
}

/** The shell only reserves the second column while it has content. */
export function useNestedSidebarOpen(): boolean {
	const { owner, approvals } = useSidebarTarget();
	return approvals || owner !== undefined;
}
