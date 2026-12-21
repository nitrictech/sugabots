import type { Workspace } from "@sugabots/contracts";
import { Link } from "@tanstack/react-router";
import {
	Check,
	ChevronsUpDownIcon,
	CircleHelp,
	LogOut,
	Plus,
	Settings2,
	UserPlus,
	UserRound,
} from "lucide-react";
import { useMemo, useState } from "react";
import { describeEnvironment, useRunningBuild } from "@/lib/help.ts";
import { settingsLink, settingsSectionLink } from "@/lib/links.ts";
import { chooseWorkspace } from "@/lib/workspace.ts";
import { MemberAvatar } from "@/screens/member-avatar.tsx";
import { AboutDialog, HelpItems } from "@/shell/HelpMenu.tsx";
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
import { IconButton } from "@/ui/primitives/icon-button.tsx";
import { initialOf } from "@/ui/primitives/initial.ts";
import {
	SidebarMenu,
	SidebarMenuButton,
	SidebarMenuItem,
	useSidebar,
} from "@/ui/primitives/sidebar.tsx";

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
	inRail = false,
}: {
	signedIn: { name: string; email: string; image?: string | null };
	current: Workspace;
	/** Every workspace you belong to, `current` among them. */
	workspaces: readonly Workspace[];
	/** Whether settings are open, which marks Workspace settings as the page open. */
	settingsOpen: boolean;
	onSignOut: () => void;
	/** At the foot of the icon rail, where only your face fits, as sidebar-09 sizes its NavUser. */
	inRail?: boolean;
}) {
	const { isMobile } = useSidebar();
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
						{inRail ? (
							<IconButton label={label} size="icon" side="top" render={<DropdownMenuTrigger />}>
								<MemberAvatar member={signedIn} />
							</IconButton>
						) : (
							<DropdownMenuTrigger
								aria-label={label}
								render={<SidebarMenuButton size="lg" className="aria-expanded:bg-muted" />}
							>
								<You signedIn={signedIn} />
								<ChevronsUpDownIcon className="ml-auto size-4" />
							</DropdownMenuTrigger>
						)}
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
										<DropdownMenuItem
											render={
												<Link
													{...settingsLink()}
													aria-current={settingsOpen ? "page" : undefined}
												/>
											}
										>
											<Settings2 />
											Workspace settings
										</DropdownMenuItem>
										<DropdownMenuItem render={<Link {...settingsSectionLink("members")} />}>
											<UserPlus />
											Invite members
										</DropdownMenuItem>
										<DropdownMenuSeparator />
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
									<UserRound />
									Preferences
								</DropdownMenuItem>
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

/** Your face, then your name over your email, as sidebar-07's NavUser shows its user. */
function You({ signedIn }: { signedIn: { name: string; email: string; image?: string | null } }) {
	return (
		<>
			<MemberAvatar member={signedIn} />
			<div className="grid flex-1 text-left text-sm leading-tight">
				<span className="truncate font-medium">{signedIn.name}</span>
				<span className="truncate text-xs">{signedIn.email}</span>
			</div>
		</>
	);
}

function WorkspaceRow({ workspace }: { workspace: Workspace }) {
	return (
		<>
			<span
				aria-hidden
				className="grid size-5 shrink-0 place-items-center rounded-xs bg-muted font-semibold text-xs text-foreground"
			>
				{initialOf(workspace.name)}
			</span>
			<span className="min-w-0 flex-1 truncate">{workspace.name}</span>
		</>
	);
}
