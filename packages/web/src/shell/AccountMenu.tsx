import {
	Check,
	ChevronsUpDown,
	CircleHelp,
	LogOut,
	Plus,
	Server,
	Sliders,
	User,
	UserPlus,
} from "@nitric/suga-icons";
import type { Workspace } from "@sugabots/contracts";
import { Link } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { describeEnvironment, useRunningBuild } from "@/lib/help.ts";
import { settingsLink, settingsSectionLink } from "@/lib/links.ts";
import { gravatarUrl, memberInitials } from "@/lib/member-avatar.ts";
import { useSession } from "@/lib/session.ts";
import { chooseWorkspace, useWorkspacePermissions } from "@/lib/workspace.ts";
import { AboutDialog, HelpItems } from "@/shell/HelpMenu.tsx";
import { Avatar, AvatarFallback, AvatarImage } from "@/ui/primitives/avatar.tsx";
import { Dialog } from "@/ui/primitives/dialog.tsx";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuSub,
	DropdownMenuSubTrigger,
	DropdownMenuTrigger,
} from "@/ui/primitives/dropdown-menu.tsx";
import { initialOf } from "@/ui/primitives/initial.ts";
import { Stack } from "@/ui/primitives/layout.tsx";
import {
	SidebarMenu,
	SidebarMenuButton,
	SidebarMenuItem,
	useSidebar,
} from "@/ui/primitives/sidebar.tsx";
import { Text } from "@/ui/primitives/typography.tsx";

/**
 * You, at the foot of the sidebar, as shadcn's sidebar-07 block draws its
 * NavUser: your face, name and email, opening a menu (without them again, as
 * the row shows them) with the workspace (its
 * settings, invitations, and switching to or making another), your
 * preferences, help, and sign-out. Help's About opens over the page, as the
 * menu closes when it is chosen.
 *
 * Choosing a workspace goes to its address, which is what decides the
 * workspace under `/$workspace`; `chooseWorkspace` also makes it the one `/`
 * opens next time.
 */
export function AccountMenu({
	signedIn,
	current,
	workspaces,
	settingsOpen,
	onSignOut,
}: {
	signedIn: { name: string; email: string; image?: string | null };
	current: Workspace;
	/** Every workspace you belong to, `current` among them. */
	workspaces: readonly Workspace[];
	/** Whether settings are open, which marks Workspace settings as the page open. */
	settingsOpen: boolean;
	onSignOut: () => void;
}) {
	const { isMobile } = useSidebar();
	const operator = useSession().me?.serverRole === "operator";
	const may = useWorkspacePermissions();
	const [menuOpen, setMenuOpen] = useState(false);
	const [aboutOpen, setAboutOpen] = useState(false);
	const label = `Account: ${signedIn.name}`;
	// Asks the API for the running version only once the menu or About is open.
	const running = useRunningBuild(menuOpen || aboutOpen);
	const environment = useMemo(() => describeEnvironment(navigator.userAgent), []);
	return (
		<>
			<SidebarMenu>
				<SidebarMenuItem>
					<DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
						<DropdownMenuTrigger aria-label={label} render={<SidebarMenuButton size="lg" />}>
							<You signedIn={signedIn} />
							<ChevronsUpDown className="ml-auto" />
						</DropdownMenuTrigger>
						<DropdownMenuContent
							className="w-fit"
							side={isMobile ? "bottom" : "right"}
							align="end"
							sideOffset={4}
						>
							<DropdownMenuGroup>
								<DropdownMenuSub>
									<DropdownMenuSubTrigger>
										<WorkspaceRow workspace={current} />
									</DropdownMenuSubTrigger>
									<DropdownMenuContent side="right" align="end" className="w-60">
										{may.updateWorkspace && (
											<>
												<DropdownMenuItem
													render={
														<Link
															{...settingsLink()}
															aria-current={settingsOpen ? "page" : undefined}
														/>
													}
												>
													<Sliders />
													Workspace settings
												</DropdownMenuItem>
												<DropdownMenuItem render={<Link {...settingsSectionLink("members")} />}>
													<UserPlus />
													Invite members
												</DropdownMenuItem>
												<DropdownMenuSeparator />
											</>
										)}
										{workspaces.map((workspace) =>
											workspace.id === current.id ? (
												<DropdownMenuItem key={workspace.id} aria-current="page">
													<WorkspaceRow workspace={workspace} />
													<Check className="text-foreground" />
												</DropdownMenuItem>
											) : (
												<DropdownMenuItem
													key={workspace.id}
													render={
														<Link
															to="/$workspace"
															params={{ workspace: workspace.slug }}
															onClick={() => chooseWorkspace(workspace.id)}
														/>
													}
												>
													<WorkspaceRow workspace={workspace} />
												</DropdownMenuItem>
											),
										)}
										<DropdownMenuItem render={<Link to="/workspace-setup" />}>
											<Plus />
											New workspace
										</DropdownMenuItem>
									</DropdownMenuContent>
								</DropdownMenuSub>
								<DropdownMenuItem render={<Link {...settingsSectionLink("account")} />}>
									<User />
									Preferences
								</DropdownMenuItem>
								{operator && (
									<DropdownMenuItem render={<Link to="/server/admin" />}>
										<Server />
										Server Admin
									</DropdownMenuItem>
								)}
								<DropdownMenuSub>
									<DropdownMenuSubTrigger>
										<CircleHelp />
										Help
									</DropdownMenuSubTrigger>
									<DropdownMenuContent side="right" align="end" className="min-w-60">
										<HelpItems
											running={running}
											environment={environment}
											onAbout={() => setAboutOpen(true)}
										/>
									</DropdownMenuContent>
								</DropdownMenuSub>
							</DropdownMenuGroup>
							<DropdownMenuSeparator />
							<DropdownMenuItem onClick={onSignOut}>
								<LogOut />
								Sign out
							</DropdownMenuItem>
						</DropdownMenuContent>
					</DropdownMenu>
				</SidebarMenuItem>
			</SidebarMenu>
			<Dialog open={aboutOpen} onOpenChange={setAboutOpen}>
				<AboutDialog running={running} environment={environment} />
			</Dialog>
		</>
	);
}

/** Keep the member's name and email within the workspace column at its narrowest. */
function You({ signedIn }: { signedIn: { name: string; email: string; image?: string | null } }) {
	const { name, email, image } = signedIn;
	return (
		<>
			<Avatar>
				<AvatarImage src={image ?? gravatarUrl(email)} alt="" />
				<AvatarFallback>{memberInitials(name)}</AvatarFallback>
			</Avatar>
			<Stack gap={0} className="min-w-0 flex-1">
				<Text weight="medium" align="start" className="truncate">
					{name}
				</Text>
				<Text size="xs" align="start" className="truncate">
					{email}
				</Text>
			</Stack>
		</>
	);
}

function WorkspaceRow({ workspace }: { workspace: Workspace }) {
	return (
		<>
			<Avatar aria-hidden size="sm">
				<AvatarFallback>{initialOf(workspace.name)}</AvatarFallback>
			</Avatar>
			<Text className="min-w-0 flex-1 truncate">{workspace.name}</Text>
		</>
	);
}
